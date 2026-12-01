import type { IngestStatus, MachineState } from '@steelview/shared';
import { INGEST_STATUSES } from '@steelview/shared';
import type { ApiClient, ShopApi } from './api-client';
import { BRIEF_MACHINE, briefFixtureSteps, type BriefStep } from './brief-fixture';
import type { SimClock } from './clock';
import { Gateway, type BatchReport } from './gateway';
import {
  OP_KIND,
  SHOP_MACHINES,
  SHOP_OPERATORS,
  type MachineKind,
  type ScenarioName,
  type ShopMachine,
} from './shop';

/** Heartbeats every 10 s and counter readings every 5 s, in real time whatever the speed (PRD 10.1). */
export const HEARTBEAT_MS = 10_000;
export const READING_MS = 5_000;
export const TICK_MS = 250;
/** Speeds offered in the UI: real pace and ×60 (the brief's 35-minute outage lasts 35 s). */
export const SPEEDS = [1, 60] as const;

// Normal-shift rates, in script time.
const CUT_PARTS_PER_MIN = 1.6;
const WELD_MIN_PER_PART = 1;
const PAINT_MIN_PER_PART = 0.6;
const JOB_EVERY_MIN = [20, 40] as const;
const MAX_OPEN_JOBS = 6;
/** Real time between the scan and the machine starting, and between the last reading and closing. */
const HANDOVER_MS = 600;
/** Real time a new order waits on the floor before the first scan. */
const JOB_DWELL_MS = 1500;

export type Disturbance =
  | 'cut_network'
  | 'restore_replay'
  | 'restart_machine'
  | 'restart_gateway'
  | 'duplicates'
  | 'shuffle'
  | 'unknown_signal'
  | 'malformed';

export const DISTURBANCES: { id: Disturbance; label: string }[] = [
  { id: 'cut_network', label: 'Cut network' },
  { id: 'restore_replay', label: 'Restore + replay' },
  { id: 'restart_machine', label: 'Restart machine' },
  { id: 'restart_gateway', label: 'Restart gateway' },
  { id: 'duplicates', label: 'Duplicates' },
  { id: 'shuffle', label: 'Shuffle' },
  { id: 'unknown_signal', label: 'Unknown signal' },
  { id: 'malformed', label: 'Malformed' },
];

interface SimJobOp {
  op_no: number;
  operation_id: string;
  name: string;
  planned_qty_pcs: number;
  planned_effort_min: number;
  status: 'waiting' | 'in_progress' | 'done';
}
interface SimJob {
  job_id: string;
  ops: SimJobOp[];
  /** Real time the order reached the floor. */
  arrivedAt: number;
}

interface Work {
  job: SimJob;
  op: SimJobOp;
  operator: (typeof SHOP_OPERATORS)[number];
  session_id: string | null;
  phase: 'opening' | 'starting' | 'running' | 'finishing';
  phaseAt: number;
  made: number;
  fraction: number;
  progressMs: number;
}

interface MachineSim extends ShopMachine {
  gateway: Gateway;
  state: MachineState;
  counter: number | null;
  work: Work | null;
  busy: boolean;
  lastBeat: number;
  lastReading: number;
  idleSinceMs: number;
  restartUntil: number | null;
  /** When the link was cut, for the replay on restore. */
  cutAt: number | null;
  scripted: boolean;
}

export interface MachineView {
  machine_id: string;
  name: string;
  kind: MachineKind;
  state: MachineState;
  counter: number | null;
  job_id: string | null;
  op_no: number | null;
  operator_name: string | null;
  gateway_id: string;
  adapter_instance_id: string;
  link_up: boolean;
  buffered: number;
  last_batch: BatchReport | null;
  batches_sent: number;
  scripted: boolean;
}

export interface JobView {
  job_id: string;
  qty: number;
  ops: {
    op_no: number;
    status: 'waiting' | 'in_progress' | 'done';
    machine_id: string | null;
    operator_name: string | null;
  }[];
}

export interface SimulationState {
  site_id: string;
  scenario: ScenarioName;
  status: 'running' | 'stopped' | 'finished';
  speed: number;
  script_elapsed_ms: number;
  machines: MachineView[];
  /** Latest happenings on the floor, newest first. */
  feed: { at: string; text: string }[];
  /** Orders on the floor and where their operation tokens are (the three newest open ones, newest first). */
  jobs: JobView[];
  /** Sums over all gateways of the per-event results the server returned. */
  totals: Record<IngestStatus, number>;
  batches_sent: number;
  errors: string[];
}

export interface SimulationOptions {
  api: ShopApi;
  clock: SimClock;
  siteId: string;
  scenario: ScenarioName;
  speed?: number;
  random?: () => number;
  newId?: () => string;
}

/**
 * The simulated shop in the browser tab (PRD 10.1): a tick loop moves script time at the chosen
 * speed, while every timestamp it produces is real. Operators scan jobs onto machines through the
 * public API, machines run and report through their gateways, and the gateways send once a second.
 * In the brief scenario cutter-01 plays the brief's script and the others keep the normal shift.
 */
export class Simulation {
  readonly siteId: string;
  readonly scenario: ScenarioName;
  private readonly api: ShopApi;
  private readonly clock: SimClock;
  private readonly random: () => number;
  private readonly machines: MachineSim[];
  private readonly jobs: SimJob[] = [];
  private nextJobNo: number;
  private nextJobAtMs = 0;
  private speed: number;
  private status: SimulationState['status'] = 'running';
  private scriptElapsed = 0;
  private lastTick: number;
  private readonly startedAt: Date;
  private feed: SimulationState['feed'] = [];
  private errors: string[] = [];
  private readonly listeners = new Set<() => void>();
  private snapshot: SimulationState;
  private briefSteps: BriefStep[];
  private briefIndex = 0;
  private briefPrevRanAt = 0;
  private readonly briefRanAt = new Map<string, number>();
  private briefDoneAt: number | null = null;
  private loopTimer = false;

  constructor(o: SimulationOptions) {
    this.api = o.api;
    this.clock = o.clock;
    this.siteId = o.siteId;
    this.scenario = o.scenario;
    this.speed = o.speed ?? 60;
    this.random = o.random ?? Math.random;
    this.startedAt = this.clock.now();
    this.lastTick = this.startedAt.getTime();
    const brief = o.scenario === 'brief_fixture';
    this.nextJobNo = brief ? 101 : 100; // J-100 belongs to the brief's script
    this.briefSteps = brief ? briefFixtureSteps() : [];
    this.machines = SHOP_MACHINES.map((m) => ({
      ...m,
      gateway: new Gateway({
        gatewayId: m.gateway_id,
        siteId: o.siteId,
        clock: o.clock,
        send: (events) => o.api.ingest(events),
        newId: o.newId,
      }),
      state: m.kind === 'paint' ? 'IDLE' : 'IDLE',
      counter: m.kind === 'cutter' ? 0 : null,
      work: null,
      busy: false,
      lastBeat: -Infinity,
      lastReading: -Infinity,
      idleSinceMs: 0,
      restartUntil: null,
      cutAt: null,
      scripted: brief && m.machine_id === BRIEF_MACHINE,
    }));
    // the first observation of every machine: its state (and counter), so nobody is NO DATA for long
    for (const m of this.machines) {
      if (m.scripted) continue;
      m.gateway.state(m.machine_id, m.state);
      if (m.counter !== null) m.gateway.count(m.machine_id, m.counter);
      m.lastReading = this.lastTick;
    }
    this.snapshot = this.buildState();
  }

  // --- the UI's view (useSyncExternalStore) ---

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getState = (): SimulationState => this.snapshot;
  private emit(): void {
    this.snapshot = this.buildState();
    for (const l of this.listeners) l();
  }

  private buildState(): SimulationState {
    const totals = Object.fromEntries(INGEST_STATUSES.map((s) => [s, 0])) as Record<
      IngestStatus,
      number
    >;
    let batches = 0;
    for (const m of this.machines) {
      for (const s of INGEST_STATUSES) totals[s] += m.gateway.totals[s];
      batches += m.gateway.batches.length;
    }
    return {
      site_id: this.siteId,
      scenario: this.scenario,
      status: this.status,
      speed: this.speed,
      script_elapsed_ms: this.scriptElapsed,
      machines: this.machines.map((m) => ({
        machine_id: m.machine_id,
        name: m.name,
        kind: m.kind,
        state: m.state,
        counter: m.counter,
        job_id: m.work?.job.job_id ?? (m.scripted && this.briefIndex > 0 ? 'J-100' : null),
        op_no: m.work?.op.op_no ?? (m.scripted && this.briefIndex > 0 ? 10 : null),
        operator_name: m.work?.operator.name ?? (m.scripted && this.briefIndex > 0 ? 'Ivan' : null),
        gateway_id: m.gateway_id,
        adapter_instance_id: m.gateway.adapterInstanceId,
        link_up: m.gateway.isLinkUp,
        buffered: m.gateway.buffered,
        last_batch: m.gateway.batches[m.gateway.batches.length - 1] ?? null,
        batches_sent: m.gateway.batches.length,
        scripted: m.scripted,
      })),
      feed: this.feed,
      jobs: this.jobs
        .filter((j) => j.ops.some((o) => o.status !== 'done'))
        .slice(-3)
        .reverse()
        .map((j) => ({
          job_id: j.job_id,
          qty: j.ops[0]!.planned_qty_pcs,
          ops: j.ops.map((o) => {
            const at = this.machines.find((m) => m.work?.op === o);
            return {
              op_no: o.op_no,
              status: o.status,
              machine_id: at?.machine_id ?? null,
              operator_name: at?.work?.operator.name ?? null,
            };
          }),
        })),
      totals,
      batches_sent: batches,
      errors: this.errors,
    };
  }

  private log(text: string): void {
    this.feed = [{ at: this.clock.now().toISOString(), text }, ...this.feed].slice(0, 12);
  }

  private fail(where: string, err: unknown): void {
    const msg = `${where}: ${err instanceof Error ? err.message : String(err)}`;
    this.errors = [msg, ...this.errors].slice(0, 20);
  }

  /** When each gateway sent its batches (diagnostics and tests). */
  batchTimes(): Record<string, number[]> {
    return Object.fromEntries(
      this.machines.map((m) => [m.gateway_id, m.gateway.batches.map((b) => b.at.getTime())]),
    );
  }

  // --- controls ---

  setSpeed(speed: number): void {
    this.speed = speed;
    this.emit();
  }

  stop(): void {
    if (this.status === 'running') this.status = 'stopped';
    this.emit();
  }

  /** Runs the tick loop on real timers until stopped (the browser). Tests call tick() instead. */
  run(sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): void {
    if (this.loopTimer) return;
    this.loopTimer = true;
    const loop = async () => {
      while (this.status === 'running') {
        await this.tick();
        await sleep(TICK_MS);
      }
      this.loopTimer = false;
    };
    void loop();
  }

  disturb(machineId: string, kind: Disturbance): void {
    const m = this.machines.find((x) => x.machine_id === machineId);
    if (!m || m.scripted) return;
    const gw = m.gateway;
    const now = this.clock.now().getTime();
    switch (kind) {
      case 'cut_network':
        gw.cutLink();
        m.cutAt = now;
        break;
      case 'restore_replay':
        // like a real gateway after an outage: the buffer and the last 30 s before the cut again
        gw.restoreLink();
        if (m.cutAt !== null) gw.replaySince(new Date(m.cutAt - 30_000));
        m.cutAt = null;
        break;
      case 'restart_machine':
        m.state = 'STOPPED';
        gw.state(m.machine_id, 'STOPPED');
        if (m.counter !== null) m.counter = 0; // the counter restarts from 0 with the controller
        m.restartUntil = now + 3000;
        break;
      case 'restart_gateway':
        gw.restart();
        break;
      case 'duplicates':
        gw.duplicateBurst();
        break;
      case 'shuffle':
        gw.shuffleDelivery();
        break;
      case 'unknown_signal':
        gw.unknownSignal(m.machine_id);
        break;
      case 'malformed':
        gw.malformed(m.machine_id);
        break;
    }
    this.log(`${DISTURBANCES.find((d) => d.id === kind)!.label} · ${m.machine_id}`);
    this.emit();
  }

  // --- the loop ---

  /** One step: script time advances by real elapsed × speed; observations are stamped with real time. */
  async tick(): Promise<void> {
    if (this.status !== 'running') return;
    const now = this.clock.now().getTime();
    const scriptDt = Math.max(0, now - this.lastTick) * this.speed;
    this.lastTick = now;
    this.scriptElapsed += scriptDt;

    for (const m of this.machines) {
      if (now - m.lastBeat >= HEARTBEAT_MS) {
        m.gateway.heartbeat(m.machine_id);
        m.lastBeat = now;
      }
    }

    await this.runBriefSteps(now);
    await this.arriveJobs();
    await Promise.all(
      this.machines.filter((m) => !m.scripted).map((m) => this.stepMachine(m, now, scriptDt)),
    );

    for (const m of this.machines) {
      if (!m.scripted && m.counter !== null && now - m.lastReading >= READING_MS) {
        m.gateway.count(m.machine_id, m.counter);
        m.lastReading = now;
      }
    }

    await Promise.all(this.machines.map((m) => m.gateway.flush()));

    // the brief scenario ends by itself, once the replay and a fresh heartbeat went out
    if (this.briefDoneAt !== null && now - this.briefDoneAt >= HEARTBEAT_MS + 2000) {
      const cutter = this.machines.find((m) => m.scripted)!;
      if (cutter.gateway.buffered === 0) {
        this.status = 'finished';
        this.log('Brief fixture finished');
      }
    }
    this.emit();
  }

  private async runBriefSteps(now: number): Promise<void> {
    const cutter = this.machines.find((m) => m.scripted);
    if (!cutter) return;
    while (this.briefIndex < this.briefSteps.length) {
      const step = this.briefSteps[this.briefIndex]!;
      const due =
        step.afterRealMs !== undefined
          ? now - this.briefPrevRanAt >= step.afterRealMs
          : this.scriptElapsed >= step.scriptMs;
      // e.g. the outage lasts at least 60 s of real time at any speed (BRIEF_MIN_OUTAGE_MS)
      const held =
        step.holdReal !== undefined &&
        now - (this.briefRanAt.get(step.holdReal.after) ?? now) < step.holdReal.ms;
      if (!due || held) return;
      try {
        await step.run({
          siteId: this.siteId,
          api: this.api,
          gateway: cutter.gateway,
          start: this.startedAt,
        });
      } catch (err) {
        this.fail(`brief: ${step.label}`, err);
      }
      this.log(`cutter-01 · ${step.label}`);
      this.briefPrevRanAt = now;
      this.briefRanAt.set(step.label, now);
      this.briefIndex += 1;
      // mirror the script on the floor view
      if (step.label.startsWith('running') || step.label === 'late RUNNING of 09:30 delivered')
        cutter.state = 'RUNNING';
      if (step.label === 'stopped') cutter.state = 'STOPPED';
      const match = /counter (\d+)/.exec(step.label);
      if (match) cutter.counter = Number(match[1]);
      if (step.label === 'running again, counter 2') cutter.counter = 2;
      if (this.briefIndex === this.briefSteps.length) this.briefDoneAt = now;
    }
  }

  private async arriveJobs(): Promise<void> {
    const open = this.jobs.filter((j) => j.ops.some((o) => o.status !== 'done')).length;
    if (this.scriptElapsed < this.nextJobAtMs || open >= MAX_OPEN_JOBS) return;
    const [lo, hi] = JOB_EVERY_MIN;
    this.nextJobAtMs = this.scriptElapsed + (lo + this.random() * (hi - lo)) * 60_000;
    const qty = 20 + Math.floor(this.random() * 21);
    const job_id = `J-${this.nextJobNo++}`;
    try {
      const job = await this.api.createJob({
        site_id: this.siteId,
        job_id,
        description: `${qty} brackets`,
        quantity_ordered_pcs: qty,
        due_at: null,
        operations: [
          {
            op_no: 10,
            name: 'Cutting',
            planned_qty_pcs: qty,
            planned_effort_min: Math.ceil(qty / CUT_PARTS_PER_MIN),
          },
          {
            op_no: 20,
            name: 'Welding',
            planned_qty_pcs: qty,
            planned_effort_min: Math.ceil(qty * WELD_MIN_PER_PART),
          },
          {
            op_no: 30,
            name: 'Painting',
            planned_qty_pcs: qty,
            planned_effort_min: Math.ceil(qty * PAINT_MIN_PER_PART),
          },
        ],
      });
      this.jobs.push({
        job_id,
        arrivedAt: this.clock.now().getTime(),
        ops: job.operations.map((o) => ({ ...o, status: 'waiting' as const })),
      });
      this.log(`${job_id} arrives: ${qty} brackets`);
    } catch (err) {
      this.fail(`create ${job_id}`, err);
    }
  }

  /** The next operation a machine of this kind can take: the job's earlier operations are done. */
  private readyOp(kind: MachineKind): { job: SimJob; op: SimJobOp } | null {
    const now = this.clock.now().getTime();
    for (const job of this.jobs) {
      // a new order lies on the floor a moment before an operator picks it up
      if (now - job.arrivedAt < JOB_DWELL_MS) continue;
      const next = job.ops.find((o) => o.status !== 'done');
      if (next && next.status === 'waiting' && OP_KIND[next.op_no] === kind)
        return { job, op: next };
    }
    return null;
  }

  private freeOperator() {
    const busy = new Set(this.machines.map((m) => m.work?.operator.operator_id).filter(Boolean));
    if (this.scenario === 'brief_fixture') busy.add('ivan'); // Ivan runs cutter-01's script
    return SHOP_OPERATORS.find((o) => !busy.has(o.operator_id)) ?? null;
  }

  /**
   * A controller reports its counter together with every state change. At a scan the machine is
   * not yet running, so the segment across the session start carries 0 parts and is not flagged
   * (PRD 4.3); at the end the last reading is inside the session.
   */
  private setState(m: MachineSim, state: MachineState, now = this.clock.now().getTime()): void {
    if (m.state === state) return;
    m.state = state;
    m.gateway.state(m.machine_id, state);
    if (m.counter !== null) {
      m.gateway.count(m.machine_id, m.counter);
      m.lastReading = now;
    }
  }

  private async stepMachine(m: MachineSim, now: number, scriptDt: number): Promise<void> {
    if (m.busy) return;
    m.busy = true;
    try {
      if (m.restartUntil !== null) {
        if (now < m.restartUntil) return;
        m.restartUntil = null;
        this.setState(m, m.work?.phase === 'running' ? 'RUNNING' : 'IDLE', now);
      }
      const w = m.work;
      if (!w) {
        const ready = this.readyOp(m.kind);
        const operator = ready && this.freeOperator();
        if (!ready || !operator) {
          m.idleSinceMs += scriptDt;
          // a paint booth without work is switched off: the gateway still answers (PRD 2.2)
          if (m.kind === 'paint' && m.idleSinceMs > 30 * 60_000) this.setState(m, 'UNAVAILABLE');
          return;
        }
        ready.op.status = 'in_progress';
        m.work = {
          ...ready,
          operator,
          session_id: null,
          phase: 'opening',
          phaseAt: now,
          made: 0,
          fraction: 0,
          progressMs: 0,
        };
        const res = await this.api.openSession({
          site_id: this.siteId,
          machine_id: m.machine_id,
          job_id: ready.job.job_id,
          op_no: ready.op.op_no,
          operator_id: operator.operator_id,
        });
        m.work.session_id = res.session.session_id;
        m.work.phase = 'starting';
        m.work.phaseAt = now;
        m.idleSinceMs = 0;
        this.log(
          `${operator.name} scans ${ready.job.job_id} · ${ready.op.op_no} at ${m.machine_id}`,
        );
        return;
      }
      if (w.phase === 'starting' && now - w.phaseAt >= HANDOVER_MS) {
        w.phase = 'running';
        this.setState(m, 'RUNNING', now);
        return;
      }
      if (w.phase === 'running') {
        if (m.kind === 'cutter') {
          w.fraction += (CUT_PARTS_PER_MIN * scriptDt) / 60_000;
          const whole = Math.floor(w.fraction);
          w.fraction -= whole;
          const add = Math.min(whole, w.op.planned_qty_pcs - w.made);
          w.made += add;
          m.counter = (m.counter ?? 0) + add;
          if (w.made >= w.op.planned_qty_pcs) this.finish(m, now);
        } else {
          w.progressMs += scriptDt;
          if (w.progressMs >= w.op.planned_effort_min * 60_000) this.finish(m, now);
        }
        return;
      }
      if (w.phase === 'finishing' && now - w.phaseAt >= HANDOVER_MS) {
        // the last reading went out before the session closes, so it is credited to this session
        await this.api.closeSession(w.session_id!, w.operator.operator_id);
        const rejected = this.random() < 0.6 ? 0 : 1 + Math.floor(this.random() * 2);
        const produced = m.kind === 'cutter' ? w.made : w.op.planned_qty_pcs;
        await this.api.confirm({
          site_id: this.siteId,
          operation_id: w.op.operation_id,
          good_pcs: Math.max(1, produced - rejected),
          rejected_pcs: Math.min(rejected, produced - 1),
          session_id: w.session_id,
          confirmed_by: w.operator.operator_id,
        });
        w.op.status = 'done';
        m.work = null;
        this.log(
          `${w.operator.name} confirms ${w.job.job_id} · ${w.op.op_no}: ${Math.max(1, produced - rejected)} good`,
        );
      }
    } catch (err) {
      this.fail(m.machine_id, err);
      // a scan that failed leaves the operation waiting for the next free machine
      if (m.work?.phase === 'opening') {
        m.work.op.status = 'waiting';
        m.work = null;
      }
    } finally {
      m.busy = false;
    }
  }

  private finish(m: MachineSim, now: number): void {
    const w = m.work!;
    this.setState(m, 'IDLE', now);
    w.phase = 'finishing';
    w.phaseAt = now;
  }
}

/** Clock offset to the server (half the round trip), so observed_at and session times share a clock. */
export async function measureServerOffset(api: ApiClient): Promise<number> {
  const t0 = Date.now();
  const res = await api.request<{ now: string }>('GET', '/healthz');
  const t1 = Date.now();
  return Date.parse(res.body.now) - (t0 + t1) / 2;
}
