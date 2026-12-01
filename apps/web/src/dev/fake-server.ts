import type { ApiResult, ShopApi } from '@steelview/simulator';
import { SHOP_MACHINES } from '@steelview/simulator';
import type {
  CreateJobRequest,
  IngestEventResult,
  IngestResponse,
  IngestRowDto,
  IngestStatus,
  JobDto,
  JobProgressDto,
  LiveRow,
  MachineState,
  MachineStatusDto,
  OpenSessionResponse,
  ParkedEventDto,
  ReconciliationRowDto,
  SessionDto,
} from '@steelview/shared';

/**
 * Dev storyboard only (plan 10.1): a tiny in-browser stand-in for the api, so motion beats play
 * deterministically without a backend. It implements what the simulator calls and projects the
 * same live rows the SSE stream sends. It is not the product: no compute-on-read timeline, parts
 * are plain sums of good counter increases inside a session.
 */
type Envelope = {
  event_id: string;
  machine_id: string;
  observed_at: string;
  signal: string;
  value: unknown;
  quality: string;
};

const STATUSES: IngestStatus[] = ['accepted', 'duplicate', 'conflict', 'quarantined', 'rejected'];
const OPERATORS: Record<string, string> = {
  ivan: 'Ivan',
  petro: 'Petro',
  olena: 'Olena',
  mykola: 'Mykola',
};

interface Session extends SessionDto {
  parts: number;
}

export class FakeServer implements ShopApi {
  private readonly events = new Map<string, string>();
  private readonly byMachine = new Map<string, Envelope[]>();
  private readonly sessions: Session[] = [];
  private readonly jobs = new Map<string, JobDto>();
  private readonly confirmed = new Map<string, { good: number; rejected: number }>();
  private readonly counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<
    IngestStatus,
    number
  >;
  private readonly parked: ParkedEventDto[] = [];
  private seq = 0;

  constructor(
    private readonly now: () => number,
    readonly siteId: string,
  ) {}

  private iso = () => new Date(this.now()).toISOString();

  async createJob(req: CreateJobRequest): Promise<JobDto> {
    const job: JobDto = {
      site_id: this.siteId,
      job_id: req.job_id,
      description: req.description,
      quantity_ordered_pcs: req.quantity_ordered_pcs,
      due_at: null,
      created_at: this.iso(),
      operations: req.operations.map((o) => ({
        ...o,
        job_id: req.job_id,
        operation_id: `${req.job_id}/${o.op_no}`,
      })),
    };
    this.jobs.set(job.job_id, job);
    return job;
  }

  async openSession(req: {
    machine_id: string;
    job_id: string;
    op_no: number;
    operator_id: string;
  }): Promise<OpenSessionResponse> {
    const open = this.sessions.find((s) => s.machine_id === req.machine_id && !s.closed_at);
    if (open)
      Object.assign(open, {
        closed_at: this.iso(),
        closed_by: req.operator_id,
        close_reason: 'replaced_by_new_scan',
      });
    const session: Session = {
      session_id: `s-${++this.seq}`,
      site_id: this.siteId,
      machine_id: req.machine_id,
      operation_id: `${req.job_id}/${req.op_no}`,
      job_id: req.job_id,
      op_no: req.op_no,
      operator_id: req.operator_id,
      operator_name: OPERATORS[req.operator_id] ?? req.operator_id,
      opened_at: this.iso(),
      closed_at: null,
      closed_by: null,
      close_reason: null,
      parts: 0,
    };
    this.sessions.push(session);
    return { session, closed_previous: null };
  }

  async closeSession(sessionId: string, closedBy: string): Promise<unknown> {
    const s = this.sessions.find((x) => x.session_id === sessionId);
    if (s && !s.closed_at)
      Object.assign(s, { closed_at: this.iso(), closed_by: closedBy, close_reason: 'operator' });
    return s;
  }

  async confirm(req: {
    operation_id: string;
    good_pcs: number;
    rejected_pcs?: number;
  }): Promise<unknown> {
    const c = this.confirmed.get(req.operation_id) ?? { good: 0, rejected: 0 };
    this.confirmed.set(req.operation_id, {
      good: c.good + req.good_pcs,
      rejected: c.rejected + (req.rejected_pcs ?? 0),
    });
    return c;
  }

  async ingest(raw: unknown[]): Promise<ApiResult<IngestResponse>> {
    const results: IngestEventResult[] = raw.map((r, index) => {
      const e = r as Partial<Envelope> | null;
      const id = typeof e?.event_id === 'string' ? e.event_id : null;
      const park = (status: 'quarantined' | 'rejected', reason: string): IngestEventResult => {
        this.parked.unshift({
          id: ++this.seq,
          kind: status,
          event_id: id,
          machine_id: e?.machine_id ?? null,
          reason,
          received_at: this.iso(),
        });
        return { index, event_id: id, status, reason };
      };
      if (
        !e ||
        !id ||
        typeof e.observed_at !== 'string' ||
        typeof e.signal !== 'string' ||
        (typeof e.value === 'string' && e.signal === 'parts_count')
      ) {
        return park('rejected', 'invalid_envelope');
      }
      if (!['state', 'parts_count', 'heartbeat'].includes(e.signal))
        return park('quarantined', `unknown_signal: ${e.signal}`);
      if (!SHOP_MACHINES.some((m) => m.machine_id === e.machine_id))
        return park('quarantined', 'unknown_machine');
      const body = JSON.stringify({ ...e, event_id: undefined });
      const stored = this.events.get(id);
      if (stored !== undefined)
        return { index, event_id: id, status: stored === body ? 'duplicate' : 'conflict' };
      this.events.set(id, body);
      const list = this.byMachine.get(e.machine_id!) ?? [];
      list.push(e as Envelope);
      list.sort((a, b) => a.observed_at.localeCompare(b.observed_at));
      this.byMachine.set(e.machine_id!, list);
      return { index, event_id: id, status: 'accepted' };
    });
    const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<IngestStatus, number>;
    for (const r of results) {
      counts[r.status] += 1;
      this.counts[r.status] += 1;
    }
    return { status: 200, body: { results, counts } };
  }

  /** Parts of a session: good counter increases observed inside it (a lower reading is a reset). */
  private partsIn(s: SessionDto): number {
    const from = s.opened_at;
    const to = s.closed_at ?? '9999';
    let prev: number | null = null;
    let parts = 0;
    for (const e of this.byMachine.get(s.machine_id) ?? []) {
      if (e.signal !== 'parts_count' || e.quality !== 'good') continue;
      const v = e.value as number;
      if (prev !== null && e.observed_at >= from && e.observed_at < to)
        parts += v < prev ? v : v - prev;
      prev = v;
    }
    return parts;
  }

  /** The rows the live stream would push (machine:*, job:*, ingest, reconciliation). */
  rows(): Map<string, LiveRow> {
    const now = this.now();
    const rows = new Map<string, LiveRow>();
    for (const m of SHOP_MACHINES) {
      const evs = this.byMachine.get(m.machine_id) ?? [];
      const last = evs[evs.length - 1];
      const states = evs.filter((e) => e.signal === 'state' && e.quality === 'good');
      const state = (states[states.length - 1]?.value as MachineState | undefined) ?? null;
      const freshness = !last
        ? 'NO DATA'
        : now - Date.parse(last.observed_at) > 30_000
          ? 'STALE'
          : 'LIVE';
      const s = this.sessions.find((x) => x.machine_id === m.machine_id && !x.closed_at);
      const row: MachineStatusDto = {
        machine_id: m.machine_id,
        name: m.name,
        freshness,
        last_seen_at: last?.observed_at ?? null,
        state,
        state_since: states[states.length - 1]?.observed_at ?? null,
        data_quality: null,
        session: s
          ? {
              session_id: s.session_id,
              operation_id: s.operation_id,
              job_id: s.job_id,
              op_no: s.op_no,
              operator_id: s.operator_id,
              operator_name: s.operator_name,
              opened_at: s.opened_at,
              open_over_12h: false,
              parts_counted: this.partsIn(s),
              possibly_incomplete: freshness !== 'LIVE',
            }
          : null,
      };
      rows.set(`machine:${m.machine_id}`, row);
    }
    for (const job of this.jobs.values()) {
      const ops = job.operations.map((o) => {
        const counted = this.sessions
          .filter((s) => s.operation_id === o.operation_id)
          .reduce((n, s) => n + this.partsIn(s), 0);
        const c = this.confirmed.get(o.operation_id) ?? { good: 0, rejected: 0 };
        return {
          ...o,
          confirmed_good_pcs: c.good,
          confirmed_rejected_pcs: c.rejected,
          counted_pcs: counted,
          possibly_incomplete: false,
          stale_machines: [],
        };
      });
      const effort = ops.reduce((n, o) => n + o.planned_effort_min, 0);
      const pct = (f: (o: (typeof ops)[number]) => number) =>
        (ops.reduce((n, o) => n + o.planned_effort_min * Math.min(1, f(o) / o.planned_qty_pcs), 0) /
          effort) *
        100;
      const confirmed = pct((o) => o.confirmed_good_pcs);
      const estimate = Math.max(
        confirmed,
        Math.min(
          99,
          pct((o) => Math.max(o.confirmed_good_pcs, o.counted_pcs)),
        ),
      );
      const progress: JobProgressDto = {
        site_id: this.siteId,
        job_id: job.job_id,
        confirmed_pct: confirmed.toFixed(1),
        estimate_pct: estimate.toFixed(1),
        operations: ops,
      };
      rows.set(`job:${job.job_id}`, progress);
    }
    const ingest: IngestRowDto = {
      counts: { ...this.counts },
      latest_parked: this.parked.slice(0, 10),
    };
    rows.set('ingest', ingest);
    const rec: ReconciliationRowDto = { site_id: this.siteId, items: [], window_hours: 24 };
    rows.set('reconciliation', rec);
    return rows;
  }
}
