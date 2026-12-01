import { FakeClock, type LiveRow } from '@steelview/shared';
import { fakeSimClock, Simulation, type Disturbance } from '@steelview/simulator';
import type { LiveSite } from '../live';
import { FakeServer } from './fake-server';

/** Storyboard clock start: fixed, so every capture of a beat shows the same times. */
export const STORY_START = '2026-03-02T09:00:00.000Z';
const SIM_TICK_MS = 250;
const PUSH_MS = 2000;

export type BeatAction = (p: Player) => void;

/** Off-stage preparation of a beat: run the simulation until its precondition holds. */
export interface Warmup {
  run(ms: number): Promise<void>;
  until(pred: (p: Player) => boolean, capMs?: number): Promise<void>;
  act(a: BeatAction): void;
}

/**
 * One motion beat (plan 10.1): `prepare` brings the shop into the beat's starting state off stage,
 * then the stage plays `durationMs` with `actions` at beat times.
 */
export interface Beat {
  id: string;
  title: string;
  durationMs: number;
  prepare?: (w: Warmup) => Promise<void>;
  actions?: [number, BeatAction][];
}

function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Plays a beat on a controllable clock: the real Simulation (seeded) against the in-browser
 * FakeServer, the server's rows "pushed" every 2 s like the live stream. Play, pause, step, speed.
 */
export class Player {
  readonly clock = new FakeClock(STORY_START);
  server!: FakeServer;
  sim!: Simulation;
  beat!: Beat;
  /** Beat time in ms (negative during warm-up). */
  t = 0;
  speed = 1;
  playing = false;
  status: 'loading' | 'ready' | 'playing' | 'paused' | 'done' = 'loading';
  live: LiveSite = {
    status: 'open',
    serverAt: null,
    rows: new Map(),
    versions: new Map(),
    received: false,
  };
  private base = 0;
  private dirty = false;
  private lastEmit = 0;
  private nextTick = 0;
  private nextPush = 0;
  private pendingActions: [number, BeatAction][] = [];
  private busy = false;
  private raf = 0;
  private lastFrame = 0;
  private carry = 0;
  private readonly listeners = new Set<() => void>();
  private version = 0;

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getVersion = () => this.version;
  private emit() {
    this.version += 1;
    (window as unknown as { __storyboard: unknown }).__storyboard = {
      beat: this.beat?.id,
      status: this.status,
      t: this.t,
    };
    for (const l of this.listeners) l();
  }

  disturb = (machine: string, d: Disturbance) => this.sim.disturb(machine, d);

  async load(beat: Beat): Promise<void> {
    this.pause();
    this.status = 'loading';
    this.emit();
    this.beat = beat;
    this.clock.set(STORY_START);
    let ids = 0;
    this.server = new FakeServer(() => this.clock.now().getTime(), 'run-storyboard');
    this.sim = new Simulation({
      api: this.server,
      clock: fakeSimClock(this.clock),
      siteId: 'run-storyboard',
      scenario: 'normal_shift',
      speed: 60,
      random: seeded(42),
      newId: () => `00000000-0000-4000-8000-${(++ids).toString(16).padStart(12, '0')}`,
    });
    this.live = {
      status: 'open',
      serverAt: null,
      rows: new Map(),
      versions: new Map(),
      received: false,
    };
    this.base = this.clock.now().getTime();
    this.nextTick = this.base;
    this.nextPush = this.base;
    this.t = 0;
    this.pendingActions = [];
    // off stage: run until the beat's starting state, then beat time starts at 0
    await beat.prepare?.({
      run: (ms) => this.advanceTo(this.t + ms),
      until: async (pred, capMs = 300_000) => {
        const stopAt = this.t + capMs;
        while (!pred(this) && this.t < stopAt) await this.advanceTo(this.t + 250);
      },
      act: (a) => a(this),
    });
    this.base += this.t;
    this.t = 0;
    this.pendingActions = [...(beat.actions ?? [])];
    this.status = 'ready';
    this.emit();
  }

  /** Moves beat time to `target`: simulation ticks every 250 ms, server pushes every 2 s, actions on time. */
  private async advanceTo(target: number): Promise<void> {
    const base = this.base;
    while (this.t < target) {
      const nextAction = this.pendingActions.length
        ? Math.min(...this.pendingActions.map((a) => a[0]))
        : Infinity;
      const nextTickT = this.nextTick - base;
      const nextPushT = this.nextPush - base;
      const step = Math.min(target, nextAction, nextTickT, nextPushT);
      this.t = Math.max(this.t, step);
      this.clock.set(new Date(base + this.t));
      for (const a of this.pendingActions.filter((x) => x[0] <= this.t)) a[1](this);
      this.pendingActions = this.pendingActions.filter((x) => x[0] > this.t);
      if (this.t >= nextTickT) {
        await this.sim.tick();
        this.dirty = true;
        this.nextTick += SIM_TICK_MS;
      }
      if (this.t >= nextPushT) {
        this.push();
        this.dirty = true;
        this.nextPush += PUSH_MS;
      }
      if (step === target) break;
    }
    this.t = target;
    this.clock.set(new Date(base + this.t));
  }

  /** What the live stream does: diff rows, bump versions of the changed ones. */
  private push(): void {
    const rows = this.server.rows();
    const versions = new Map(this.live.versions);
    for (const [k, v] of rows) {
      if (JSON.stringify(this.live.rows.get(k)) !== JSON.stringify(v))
        versions.set(k, (versions.get(k) ?? 0) + 1);
    }
    this.live = {
      status: 'open',
      serverAt: this.clock.now().toISOString(),
      rows: new Map<string, LiveRow>(rows),
      versions,
      received: true,
    };
  }

  play(): void {
    if (this.status === 'loading') return;
    if (this.t >= this.beat.durationMs) return;
    this.playing = true;
    this.status = 'playing';
    this.lastFrame = performance.now();
    this.carry = 0;
    const frame = async (now: number) => {
      if (!this.playing) return;
      this.carry += (now - this.lastFrame) * this.speed;
      this.lastFrame = now;
      if (!this.busy && this.carry >= 16) {
        this.busy = true;
        const target = Math.min(this.beat.durationMs, this.t + this.carry);
        this.carry = 0;
        await this.advanceTo(target);
        this.busy = false;
        if (this.t >= this.beat.durationMs) {
          this.playing = false;
          this.status = 'done';
        }
        // re-render when something happened, or every 100 ms for the clock readout (not every frame)
        if (this.dirty || this.status === 'done' || now - this.lastEmit >= 100) {
          this.dirty = false;
          this.lastEmit = now;
          this.emit();
        }
      }
      if (this.playing) this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
    this.emit();
  }

  pause(): void {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    if (this.status === 'playing') this.status = 'paused';
    this.emit();
  }

  async step(ms = 100): Promise<void> {
    this.pause();
    await this.advanceTo(Math.min(this.beat.durationMs, this.t + ms));
    if (this.t >= this.beat.durationMs) this.status = 'done';
    this.emit();
  }

  setSpeed(speed: number): void {
    this.speed = speed;
    this.emit();
  }
}

const machine = (p: Player, id: string) =>
  p.sim.getState().machines.find((m) => m.machine_id === id)!;
const running = (id: string) => (p: Player) => machine(p, id).state === 'RUNNING';
const cut =
  (m: string): BeatAction =>
  (p) =>
    p.disturb(m, 'cut_network');
const restore =
  (m: string): BeatAction =>
  (p) =>
    p.disturb(m, 'restore_replay');
const stop: BeatAction = (p) => p.sim.stop();
const cutterRunning = (w: Warmup) => w.until(running('cutter-01'));

/** The ten beats of plan 10.1, each in isolation from a known state. */
export const BEATS: Beat[] = [
  { id: 'job-arrives', title: 'Job arrives', durationMs: 2500 },
  { id: 'job-splits', title: 'Job splits into operations', durationMs: 3000 },
  {
    id: 'operator-carries',
    title: 'Operator carries a token to a machine',
    durationMs: 3500,
    prepare: (w) => w.until((p) => p.sim.getState().jobs.length > 0),
  },
  {
    id: 'machine-runs',
    title: 'Machine runs and emits events',
    durationMs: 6000,
    prepare: async (w) => {
      await cutterRunning(w);
      await w.run(2000);
    },
  },
  {
    id: 'link-cut',
    title: 'Link cut, buffer fills',
    durationMs: 9000,
    prepare: cutterRunning,
    actions: [[500, cut('cutter-01')]],
  },
  {
    id: 'restore-drains',
    title: 'Restore, buffer drains (duplicates grey)',
    durationMs: 4000,
    prepare: async (w) => {
      await cutterRunning(w);
      w.act(cut('cutter-01'));
      await w.run(12_000);
    },
    actions: [[500, restore('cutter-01')]],
  },
  {
    id: 'event-drops',
    title: 'Event drops through the API strip',
    durationMs: 3000,
    prepare: async (w) => {
      await cutterRunning(w);
      await w.run(3000);
    },
  },
  {
    id: 'server-flash',
    title: 'Server cell flashes',
    durationMs: 5000,
    prepare: async (w) => {
      await cutterRunning(w);
      await w.run(1000);
    },
  },
  {
    id: 'machine-goes-stale',
    title: 'Machine goes stale',
    durationMs: 6000,
    prepare: async (w) => {
      await cutterRunning(w);
      w.act(cut('cutter-01'));
      await w.run(27_000);
    },
  },
  {
    id: 'operation-done',
    title: 'Operation done, token returns',
    durationMs: 3000,
    prepare: async (w) => {
      await cutterRunning(w);
      // the cut is finished: the machine goes idle, the session closes a moment later
      await w.until((p) => machine(p, 'cutter-01').state === 'IDLE');
    },
  },
  {
    id: 'run-starts-stops',
    title: 'Run starts and stops',
    durationMs: 8000,
    actions: [[5000, stop]],
  },
];

/**
 * A 2-minute normal shift with disturbances: the capture script's fallback for the frame-time
 * probe and the long video when no api is running (not one of the ten beats).
 */
export const SHIFT_BEAT: Beat = {
  id: 'shift-2min',
  title: 'Normal shift, 2 minutes, disturbances',
  durationMs: 120_000,
  actions: [
    [20_000, cut('cutter-02')],
    [40_000, restore('cutter-02')],
    [55_000, (p) => p.disturb('cutter-01', 'duplicates')],
    [70_000, (p) => p.disturb('welder-01', 'unknown_signal')],
    [80_000, (p) => p.disturb('paint-01', 'malformed')],
    [95_000, (p) => p.disturb('cutter-01', 'restart_machine')],
  ],
};
export const ALL_BEATS = [...BEATS, SHIFT_BEAT];
