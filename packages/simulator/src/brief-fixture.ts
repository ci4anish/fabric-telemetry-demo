import type { ApiClient, ShopApi } from './api-client';
import type { Gateway } from './gateway';
import type { Scheduler } from './scheduler';

/**
 * The take-home brief's telemetry fixture for cutter-01, as PRD 10.4 states it, with its literal
 * times:
 *
 *  09:00     a session opens for J-100 operation 10 (Ivan); heartbeats every 10 s from now on
 *  09:05     RUNNING; the counter reads 0 and rises to 40 by 09:30 (0, 8, 16, 24, 32, 40)
 *  09:20     that reading is sent twice
 *  09:30     a RUNNING state is observed, but delivered only after the STOPPED of 09:31
 *  09:31     STOPPED (the machine restarts); its batch goes out before the 09:30 RUNNING
 *  09:32     RUNNING again; the counter, reset by the restart, reads 2; then the link drops
 *  09:32–10:07  no heartbeats arrive for 35 minutes (the gateway keeps observing and buffering)
 *  10:07     the link is back: every event from 09:00 onwards is replayed, not only the buffered ones
 *  10:07:10  heartbeats resume
 *
 * Expected: 0→…→40 counted 40, 40→2 reset +2 = 42 parts on J-100 op 10, exactly once; the late
 * RUNNING repeats the current state and adds no interval; cutter-01 stale during the gap, live after.
 * Not stated by the brief, chosen here: no counter readings after 09:32 (the brief lists none).
 */
export const BRIEF_MACHINE = 'cutter-01';

export interface BriefFixtureOptions {
  /** UTC day of the script, e.g. '2026-03-02'. */
  day: string;
  siteId: string;
  api: ApiClient;
  gateway: Gateway;
  scheduler: Scheduler;
  /** Called after each step's batch went out (the fixture test checks staleness here). */
  onStep?: (label: string, at: Date) => unknown | Promise<unknown>;
}

export const J100_JOB = (site_id: string) => ({
  site_id,
  job_id: 'J-100',
  description: '50 brackets',
  quantity_ordered_pcs: 50,
  due_at: null,
  operations: [
    { op_no: 10, name: 'Cutting', planned_qty_pcs: 50, planned_effort_min: 60 },
    { op_no: 20, name: 'Welding', planned_qty_pcs: 50, planned_effort_min: 240 },
    { op_no: 30, name: 'Painting', planned_qty_pcs: 50, planned_effort_min: 120 },
  ],
});

/** Script offsets are minutes from 09:00, as in the brief. */
const SCRIPT_START = '09:00';
const scriptMs = (hhmmss: string) => {
  const [h, m, sec] = (hhmmss.length === 5 ? `${hhmmss}:00` : hhmmss).split(':').map(Number);
  return ((h! - 9) * 3600 + m! * 60 + sec!) * 1000;
};

export interface BriefStepContext {
  siteId: string;
  api: ShopApi;
  gateway: Gateway;
  /** When the script started (09:00 in script time), for the replay. */
  start: Date;
}

/**
 * One step of the script: due at `script` time (scaled by the run's speed), or `afterRealMs` real
 * milliseconds after the previous step ran (for "the next batch", which goes out once a second in
 * real time whatever the speed).
 */
export interface BriefStep {
  label: string;
  scriptMs: number;
  afterRealMs?: number;
  /** Not before `ms` real milliseconds after the step labelled `after` ran, whatever the speed. */
  holdReal?: { after: string; ms: number };
  run(ctx: BriefStepContext): unknown | Promise<unknown>;
}

/**
 * The link stays down at least this long in real time, so the machine is visibly STALE for about
 * 30 s (stale after 30 s of silence) even at ×60, where 35 script minutes take 35 s. Every
 * timestamp stays real; only the restore waits.
 */
export const BRIEF_MIN_OUTAGE_MS = 60_000;

/** Script time at which cutter-01's script is over (heartbeats resumed). */
export const BRIEF_END_SCRIPT_MS = scriptMs('10:07:20');

/** The brief's cutter-01 script (see the comment above) as timed steps, shared by tests and the browser. */
export function briefFixtureSteps(): BriefStep[] {
  const m = BRIEF_MACHINE;
  const at = (
    time: string,
    label: string,
    run: BriefStep['run'],
    afterRealMs?: number,
    holdReal?: BriefStep['holdReal'],
  ): BriefStep => ({
    label,
    scriptMs: scriptMs(time),
    afterRealMs,
    holdReal,
    run,
  });
  return [
    at(SCRIPT_START, 'session opened', async ({ api, siteId }) => {
      await api.createJob(J100_JOB(siteId));
      await api.openSession({
        site_id: siteId,
        machine_id: m,
        job_id: 'J-100',
        op_no: 10,
        operator_id: 'ivan',
      });
    }),
    at('09:05', 'running', ({ gateway: gw }) => {
      gw.state(m, 'RUNNING');
      gw.count(m, 0);
    }),
    at('09:10', 'counter 8', ({ gateway }) => gateway.count(m, 8)),
    at('09:15', 'counter 16', ({ gateway }) => gateway.count(m, 16)),
    at('09:20', 'counter 24 sent twice', ({ gateway: gw }) => gw.repeat(gw.count(m, 24))),
    at('09:25', 'counter 32', ({ gateway }) => gateway.count(m, 32)),
    at('09:30', 'counter 40, RUNNING held back', ({ gateway: gw }) => {
      gw.count(m, 40);
      gw.holdBack(gw.state(m, 'RUNNING'));
    }),
    at('09:31', 'stopped', ({ gateway }) => gateway.state(m, 'STOPPED')),
    // after the 09:31 batch went out: the 09:30 RUNNING arrives late
    at(
      '09:31',
      'late RUNNING of 09:30 delivered',
      ({ gateway }) => gateway.releaseHeldBack(),
      1000,
    ),
    at('09:32', 'running again, counter 2', ({ gateway: gw }) => {
      gw.state(m, 'RUNNING');
      gw.count(m, 2);
    }),
    at('09:32', 'link cut', ({ gateway }) => gateway.cutLink(), 1000),
    at('09:40', 'during the outage', () => undefined),
    at(
      '10:07',
      'link restored, replay from 09:00',
      ({ gateway: gw, start }) => {
        gw.restoreLink();
        gw.replaySince(start);
      },
      undefined,
      { after: 'link cut', ms: BRIEF_MIN_OUTAGE_MS },
    ),
    at('10:07:20', 'heartbeats resumed', () => undefined),
  ];
}

/**
 * The fixture test's driver (PRD 10.4): literal times on the scheduler's clock, no speed-up.
 * Heartbeats every 10 s and a flush every second, like the browser's tick loop.
 */
export function scheduleBriefFixture(o: BriefFixtureOptions): void {
  const { day, siteId, api, gateway, scheduler: s } = o;
  const start = new Date(`${day}T09:00:00Z`);
  const end = new Date(start.getTime() + BRIEF_END_SCRIPT_MS);
  const ctx: BriefStepContext = { siteId, api, gateway, start };
  let previous = start.getTime();
  const ranAt = new Map<string, number>();
  for (const step of briefFixtureSteps()) {
    let at =
      step.afterRealMs !== undefined
        ? previous + step.afterRealMs
        : start.getTime() + step.scriptMs;
    if (step.holdReal) at = Math.max(at, ranAt.get(step.holdReal.after)! + step.holdReal.ms);
    previous = at;
    ranAt.set(step.label, at);
    s.at(new Date(at), async () => {
      await step.run(ctx);
      await o.onStep?.(step.label, new Date(at));
    });
    // heartbeats are added after the first step, so at 09:00 the session opens before the first one
    if (step.label === 'session opened') {
      s.every(10_000, start, end, () => gateway.heartbeat(BRIEF_MACHINE));
    }
  }
  // the gateway sends once a second; with nothing buffered (or the link cut) it sends nothing
  s.every(1000, start, new Date(end.getTime() + 10_000), () => gateway.flush());
}
