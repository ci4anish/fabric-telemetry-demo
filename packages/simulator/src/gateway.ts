import type {
  EventEnvelope,
  IngestResponse,
  IngestStatus,
  MachineState,
  Quality,
} from '@steelview/shared';
import { INGEST_STATUSES, MAX_BATCH_EVENTS, SIGNAL_SPECS } from '@steelview/shared';
import type { ApiResult } from './api-client';
import type { SimClock } from './clock';

export const BATCH_INTERVAL_MS = 1000;

export interface GatewayOptions {
  gatewayId: string;
  siteId: string;
  clock: SimClock;
  send: (events: unknown[]) => Promise<ApiResult<IngestResponse>>;
  newId?: () => string;
  mappingVersion?: string;
}

/** What one flush did; the UI animates one packet per batch (PRD 9.2). */
export interface BatchReport {
  at: Date;
  size: number;
  /** null when the request failed or the response was lost: everything stays in the buffer. */
  counts: Record<IngestStatus, number> | null;
  /** How many of the batch's events are heartbeats (a heartbeat-only batch blinks, it does not fly). */
  heartbeats: number;
}

const emptyCounts = () =>
  Object.fromEntries(INGEST_STATUSES.map((s) => [s, 0])) as Record<IngestStatus, number>;

/**
 * The on-site gateway (PRD 1.1, 10.1): stamps each observation with an event_id and a sequence when
 * it happens, keeps it in a buffer, and sends the buffer as one batch at most once a second until it
 * gets a per-event result. While the link is cut the buffer grows; on restore it drains.
 */
export class Gateway {
  readonly gatewayId: string;
  readonly siteId: string;
  private readonly clock: SimClock;
  private readonly sendFn: GatewayOptions['send'];
  private readonly newId: () => string;
  private readonly mappingVersion: string;

  adapterInstanceId: string;
  private sequence = 0;
  private buffer: unknown[] = [];
  private linkUp = true;
  private loseNextResponse = false;
  private shuffleNext = false;
  private inFlight = false;
  private lastSentAt = -Infinity;

  /** Every distinct observation this gateway produced (for checks: row count = distinct observations). */
  readonly producedIds = new Set<string>();
  /** Every observation, in the order it was made (what a replay draws from). */
  private readonly log: EventEnvelope[] = [];
  private heldBack: EventEnvelope[] = [];
  readonly totals = emptyCounts();
  readonly batches: BatchReport[] = [];
  /** The most recently delivered events, for the duplicate burst. */
  private recentlyDelivered: unknown[] = [];

  constructor(opts: GatewayOptions) {
    this.gatewayId = opts.gatewayId;
    this.siteId = opts.siteId;
    this.clock = opts.clock;
    this.sendFn = opts.send;
    this.newId = opts.newId ?? (() => crypto.randomUUID());
    this.mappingVersion = opts.mappingVersion ?? 'map-1';
    this.adapterInstanceId = this.bootId();
  }

  private bootId(): string {
    return `${this.gatewayId}:boot-${this.newId()}`;
  }

  get buffered(): number {
    return this.buffer.length;
  }
  get isLinkUp(): boolean {
    return this.linkUp;
  }
  get currentSequence(): number {
    return this.sequence;
  }

  /** An observation, stamped now; the envelope (with its event_id) never changes afterwards. */
  observe(
    machineId: string,
    signal: string,
    value: unknown,
    opts: { quality?: Quality; unit?: string } = {},
  ): EventEnvelope {
    const known = SIGNAL_SPECS[signal as keyof typeof SIGNAL_SPECS];
    const event = {
      event_id: this.newId(),
      schema_version: 1,
      site_id: this.siteId,
      machine_id: machineId,
      adapter_instance_id: this.adapterInstanceId,
      source_sequence: ++this.sequence,
      observed_at: this.clock.now().toISOString(),
      signal,
      value,
      unit: opts.unit ?? known?.unit ?? 'unknown',
      quality: opts.quality ?? 'good',
      mapping_version: this.mappingVersion,
    } as EventEnvelope;
    this.producedIds.add(event.event_id);
    this.log.push(event);
    this.buffer.push(event);
    return event;
  }

  heartbeat(machineId: string) {
    return this.observe(machineId, 'heartbeat', null);
  }
  state(machineId: string, state: MachineState) {
    return this.observe(machineId, 'state', state);
  }
  count(machineId: string, value: number, quality: Quality = 'good') {
    return this.observe(machineId, 'parts_count', value, { quality });
  }

  /**
   * Sends the buffer as one batch, at most once per BATCH_INTERVAL_MS of clock time and never two
   * at once. Events leave the buffer only when the response gives them a status; a 5xx, a network
   * error or a lost response keeps them for the next try, and the server's dedup absorbs repeats.
   */
  async flush(): Promise<BatchReport | null> {
    const now = this.clock.now();
    if (!this.linkUp || this.inFlight || this.buffer.length === 0) return null;
    if (now.getTime() - this.lastSentAt < BATCH_INTERVAL_MS) return null;
    if (this.shuffleNext) {
      this.shuffleNext = false;
      shuffleInPlace(this.buffer);
    }
    const batch = this.buffer.slice(0, MAX_BATCH_EVENTS);
    this.inFlight = true;
    this.lastSentAt = now.getTime();
    const heartbeats = batch.filter(
      (e) => (e as { signal?: unknown })?.signal === 'heartbeat',
    ).length;
    let report: BatchReport = { at: now, size: batch.length, counts: null, heartbeats };
    try {
      const res = await this.sendFn(batch);
      const lost = this.loseNextResponse;
      this.loseNextResponse = false;
      if (res.status === 200 && !lost) {
        const answered = new Set(res.body.results.map((r) => r.index));
        const remaining = batch.filter((_, i) => !answered.has(i));
        this.buffer = [...remaining, ...this.buffer.slice(batch.length)];
        for (const s of INGEST_STATUSES) this.totals[s] += res.body.counts[s];
        report = { at: now, size: batch.length, counts: res.body.counts, heartbeats };
        this.recentlyDelivered = [...this.recentlyDelivered, ...batch].slice(-50);
      }
    } catch {
      // network error: keep everything, try again next second
    } finally {
      this.inFlight = false;
    }
    this.batches.push(report);
    return report;
  }

  // --- disturbances (PRD 10.2) ---

  cutLink(): void {
    this.linkUp = false;
  }
  restoreLink(): void {
    this.linkUp = true;
  }
  /** The server commits the next batch but its response never arrives: the batch is resent later. */
  loseNextResponseOnce(): void {
    this.loseNextResponse = true;
  }
  /** The adapter restarts: new adapter_instance_id, sequence from 1. Buffered events keep their stamps. */
  restart(): void {
    this.adapterInstanceId = this.bootId();
    this.sequence = 0;
  }
  /** Sends the last `n` delivered events again (same ids, same content): all duplicates. */
  duplicateBurst(n = 20): number {
    const again = this.recentlyDelivered.slice(-n);
    this.buffer.push(...again);
    return again.length;
  }
  /** The same event twice in the buffer, e.g. a gateway that re-queues on a timeout. */
  repeat(event: EventEnvelope): void {
    this.buffer.push(event);
  }
  /** Takes an observation out of the buffer; it goes out only after releaseHeldBack(), i.e. late. */
  holdBack(event: EventEnvelope): void {
    const i = this.buffer.indexOf(event);
    if (i >= 0) this.buffer.splice(i, 1);
    this.heldBack.push(event);
  }
  releaseHeldBack(): void {
    this.buffer.push(...this.heldBack);
    this.heldBack = [];
  }
  /**
   * Re-sends every observation made at or after `since`, in observation order: the ones the server
   * already has as well as the ones still buffered (each once). Returns how many are queued.
   */
  replaySince(since: Date): number {
    const replay = this.log.filter((e) => Date.parse(e.observed_at) >= since.getTime());
    const replayed = new Set(replay);
    const rest = this.buffer.filter((e) => !replayed.has(e as EventEnvelope));
    this.buffer = [...replay, ...rest];
    return replay.length;
  }
  shuffleDelivery(): void {
    this.shuffleNext = true;
  }
  /** A signal the product does not know: quarantined. */
  unknownSignal(machineId: string): EventEnvelope {
    return this.observe(machineId, 'spindle_temp', 81.5, { unit: 'degC' });
  }
  /** Garbage the gateway should never send: rejected. */
  malformed(machineId: string): void {
    this.buffer.push({
      event_id: this.newId(),
      site_id: this.siteId,
      machine_id: machineId,
      signal: 'parts_count',
      value: 'abc',
    });
  }
}

function shuffleInPlace<T>(xs: T[]): void {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [xs[i], xs[j]] = [xs[j]!, xs[i]!];
  }
}
