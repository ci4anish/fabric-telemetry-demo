import type { ApiClient } from './api-client';
import type { Gateway } from './gateway';
import type { Scheduler } from './scheduler';

/**
 * The take-home brief's telemetry script for cutter-01, with its literal times (PRD 2.7, 3.3, 10.2).
 * The brief itself is not in the repo; this is the reconstruction the PRD describes:
 *
 *  09:00     J-100 exists; Ivan scans J-100 op 10 at cutter-01; heartbeats every 10 s from now on
 *  09:05     RUNNING; counter 0 (baseline)
 *  09:10–30  counter 8, 16, 24, 32, 40 every 5 min; the 09:20 reading is sent twice
 *  09:31     STOPPED: the machine restarts and its counter starts again from 0
 *  09:32     RUNNING; this batch reaches the server but its response is lost, then the link drops
 *  09:35     counter 2 (buffered)
 *  10:07     link restored: the 35-minute buffer is replayed, including the 09:32 batch again
 *  10:07:20  a fresh heartbeat; cutter-01 is LIVE again
 *
 * Expected: 0→8→16→24→32→40 counted 40, 40→2 reset +2 = 42 parts on J-100 op 10, exactly once.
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

  // Heartbeats every 10 s for the whole script (also while the link is cut: they are buffered).
  s.every(10_000, at('09:00:00'), at('10:07:20'), () => gw.heartbeat(m));

  step('09:05', 'running', () => {
    gw.state(m, 'RUNNING');
    gw.count(m, 0);
  });
  step('09:10', 'counter 8', () => gw.count(m, 8));
  step('09:15', 'counter 16', () => gw.count(m, 16));
  step('09:20', 'counter 24 twice', () => gw.repeat(gw.count(m, 24)));
  step('09:25', 'counter 32', () => gw.count(m, 32));
  step('09:30', 'counter 40', () => gw.count(m, 40));
  step('09:31', 'stopped, restart', () => gw.state(m, 'STOPPED'));
  step('09:32', 'running, response lost', () => {
    gw.state(m, 'RUNNING');
    gw.loseNextResponseOnce();
  });
  step('09:32:01', 'link cut', () => gw.cutLink());
  step('09:35', 'counter 2 (buffered)', () => gw.count(m, 2));
  step('09:40', 'during the outage', () => undefined);
  step('10:07', 'link restored', () => gw.restoreLink());
  step('10:07:20', 'fresh heartbeat', () => undefined);

  // The gateway sends once a second; with nothing buffered (or the link cut) it sends nothing.
  s.every(1000, at('09:00:00'), at('10:07:30'), () => gw.flush());
}
