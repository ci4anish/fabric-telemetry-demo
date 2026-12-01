import type { ApiClient } from './api-client';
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

export function scheduleBriefFixture(o: BriefFixtureOptions): void {
  const { day, siteId, api, gateway: gw, scheduler: s } = o;
  const at = (hhmmss: string) =>
    new Date(`${day}T${hhmmss.length === 5 ? `${hhmmss}:00` : hhmmss}Z`);
  const m = BRIEF_MACHINE;
  const step = (time: string, label: string, run: () => unknown) =>
    s.at(at(time), async () => {
      await run();
      await o.onStep?.(label, at(time));
    });

  step('09:00', 'session opened', async () => {
    await api.createJob(J100_JOB(siteId));
    await api.openSession({
      site_id: siteId,
      machine_id: m,
      job_id: 'J-100',
      op_no: 10,
      operator_id: 'ivan',
    });
  });

  // Heartbeats every 10 s for the whole script; while the link is down they wait in the buffer.
  s.every(10_000, at('09:00:00'), at('10:07:20'), () => gw.heartbeat(m));

  step('09:05', 'running', () => {
    gw.state(m, 'RUNNING');
    gw.count(m, 0);
  });
  step('09:10', 'counter 8', () => gw.count(m, 8));
  step('09:15', 'counter 16', () => gw.count(m, 16));
  step('09:20', 'counter 24 sent twice', () => gw.repeat(gw.count(m, 24)));
  step('09:25', 'counter 32', () => gw.count(m, 32));
  step('09:30', 'counter 40, RUNNING held back', () => {
    gw.count(m, 40);
    gw.holdBack(gw.state(m, 'RUNNING'));
  });
  step('09:31', 'stopped', () => gw.state(m, 'STOPPED'));
  // one second later, after the 09:31 batch went out: the 09:30 RUNNING arrives late
  step('09:31:01', 'late RUNNING of 09:30 delivered', () => gw.releaseHeldBack());
  step('09:32', 'running again, counter 2', () => {
    gw.state(m, 'RUNNING');
    gw.count(m, 2);
  });
  step('09:32:01', 'link cut', () => gw.cutLink());
  step('09:40', 'during the outage', () => undefined);
  step('10:07', 'link restored, replay from 09:00', () => {
    gw.restoreLink();
    gw.replaySince(at('09:00:00'));
  });
  step('10:07:20', 'heartbeats resumed', () => undefined);

  // The gateway sends once a second; with nothing buffered (or the link cut) it sends nothing.
  s.every(1000, at('09:00:00'), at('10:07:30'), () => gw.flush());
}
