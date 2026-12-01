import {
  ApiClient,
  fakeSimClock,
  Gateway,
  Scheduler,
  scheduleBriefFixture,
} from '@steelview/simulator';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test/app';

/**
 * Step 5.2 (PRD 10.4): the brief's telemetry script, played by the simulator over HTTP against the
 * real API and database, with the literal timestamps and one fake clock shared by both sides,
 * moved step by step. No speed-up, no browser.
 */
describe('brief fixture: telemetry (step 5.2)', () => {
  let t: TestApp;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const freshness: { label: string; at: string; freshness: string; last_seen_at: string | null }[] =
    [];
  let api: ApiClient;
  let gateway: Gateway;
  let siteId: string;

  beforeAll(async () => {
    t = await createTestApp('2026-03-02T08:55:00Z');
    await t.app.listen(0, '127.0.0.1');
    api = new ApiClient(fetch, await t.app.getUrl());

    // a fresh site, through the public API only
    siteId = (await api.createSite({ scenario: 'brief_fixture' })).site_id;
    await api.registerMachines(siteId, [
      { machine_id: 'cutter-01', name: 'Plasma cutter 1', max_parts_per_minute: 10 },
    ]);
    await api.registerOperators(siteId, [
      { operator_id: 'ivan', name: 'Ivan', badge_code: 'B-0001' },
    ]);

    const clock = fakeSimClock(t.clock);
    gateway = new Gateway({
      gatewayId: 'gw-01',
      siteId,
      clock,
      send: (events) => api.ingest(events),
    });
    const scheduler = new Scheduler(clock);
    scheduleBriefFixture({
      day: '2026-03-02',
      siteId,
      api,
      gateway,
      scheduler,
      onStep: async (label, at) => {
        const rows = await api.request<{
          machines: { freshness: string; last_seen_at: string | null }[];
        }>('GET', `/v1/sites/${siteId}/machine-status`);
        const m = rows.body.machines[0]!;
        freshness.push({
          label,
          at: at.toISOString().slice(11, 19),
          freshness: m.freshness,
          last_seen_at: m.last_seen_at,
        });
      },
    });
    await scheduler.run();
  }, 120_000);

  afterAll(async () => {
    await t.close();
    await pool.end();
  });

  it('42 parts are attributed to J-100 op 10, exactly once', async () => {
    const progress = await api.request<{ operations: { op_no: number; counted_pcs: number }[] }>(
      'GET',
      `/v1/jobs/J-100/progress?site=${siteId}`,
    );
    expect(progress.body.operations.find((o) => o.op_no === 10)!.counted_pcs).toBe(42);

    const timeline = await api.request<{
      segments: { verdict: string; parts: number }[];
      parts_counted: number;
    }>(
      'GET',
      `/v1/machines/cutter-01/timeline?site=${siteId}&from=2026-03-02T09:00:00Z&to=2026-03-02T10:10:00Z`,
    );
    expect(timeline.body.segments.map((s) => `${s.verdict}+${s.parts}`)).toEqual([
      'baseline+0',
      'counted+8',
      'counted+8',
      'counted+8',
      'counted+8',
      'counted+8',
      'reset+2',
    ]);
    // nothing for a person to reconcile: no gaps (heartbeats were buffered), nothing implausible
    const rec = await api.request<{ items: unknown[] }>(
      'GET',
      `/v1/sites/${siteId}/reconciliation`,
    );
    expect(rec.body.items).toEqual([]);
  });

  it('cutter-01 is STALE during the 35-minute gap and LIVE after', async () => {
    const byLabel = Object.fromEntries(freshness.map((f) => [f.label, f]));
    // the 09:32 batch (RUNNING, counter 2) went out before the link dropped at 09:32:01
    expect(byLabel['link cut']).toMatchObject({
      freshness: 'LIVE',
      last_seen_at: '2026-03-02T09:32:00.000Z',
    });
    expect(byLabel['during the outage']).toMatchObject({
      at: '09:40:00',
      freshness: 'STALE',
      last_seen_at: '2026-03-02T09:32:00.000Z',
    });
    // at 10:07 the replay has not been flushed yet: still stale
    expect(byLabel['link restored, replay from 09:00']).toMatchObject({ freshness: 'STALE' });
    const now = await api.request<{
      machines: { freshness: string; last_seen_at: string; state: string }[];
    }>('GET', `/v1/sites/${siteId}/machine-status`);
    expect(now.body.machines[0]).toMatchObject({
      freshness: 'LIVE',
      last_seen_at: '2026-03-02T10:07:20.000Z',
      state: 'RUNNING',
    });
    // the session opens at 09:00 before the first heartbeat goes out: NO DATA, then LIVE until the cut,
    // STALE at every step from the cut until the replay
    const cut = freshness.findIndex((f) => f.label === 'link cut');
    const restored = freshness.findIndex((f) => f.label === 'link restored, replay from 09:00');
    expect(freshness[0]).toMatchObject({ label: 'session opened', freshness: 'NO DATA' });
    expect(freshness.slice(1, cut).every((f) => f.freshness === 'LIVE')).toBe(true);
    expect(freshness.slice(cut + 1, restored + 1).every((f) => f.freshness === 'STALE')).toBe(true);
  });

  it('the 09:30 RUNNING arrives after the 09:31 STOPPED and does not change the state intervals', async () => {
    const { rows } = await pool.query<{ observed_at: Date; received_at: Date; value: string }>(
      `SELECT observed_at, received_at, value FROM telemetry_events
        WHERE site_id = $1 AND signal = 'state' AND observed_at IN ('2026-03-02T09:30:00Z', '2026-03-02T09:31:00Z')`,
      [siteId],
    );
    const running930 = rows.find((r) => r.value === 'RUNNING')!;
    const stopped931 = rows.find((r) => r.value === 'STOPPED')!;
    expect(running930.received_at.getTime()).toBeGreaterThan(stopped931.received_at.getTime());
    const timeline = await api.request<{ state_intervals: unknown[] }>(
      'GET',
      `/v1/machines/cutter-01/timeline?site=${siteId}&from=2026-03-02T09:00:00Z&to=2026-03-02T10:10:00Z`,
    );
    expect(timeline.body.state_intervals).toEqual([
      { state: 'RUNNING', from: '2026-03-02T09:05:00.000Z', to: '2026-03-02T09:31:00.000Z' },
      { state: 'STOPPED', from: '2026-03-02T09:31:00.000Z', to: '2026-03-02T09:32:00.000Z' },
      { state: 'RUNNING', from: '2026-03-02T09:32:00.000Z', to: null },
    ]);
  });

  it('no duplicate rows: stored rows = distinct observations; the full replay was answered `duplicate`', async () => {
    const rows = await pool.query(
      'SELECT count(*)::int AS n, count(DISTINCT event_id)::int AS d FROM telemetry_events WHERE site_id = $1',
      [siteId],
    );
    expect(rows.rows[0]).toEqual({ n: gateway.producedIds.size, d: gateway.producedIds.size });
    // everything delivered before the cut (09:00:00–09:32:00) came back in the replay, plus the
    // 09:20 reading sent twice; nothing was a conflict, nothing was parked
    const deliveredBeforeCut = await pool.query(
      "SELECT count(*)::int AS n FROM telemetry_events WHERE site_id = $1 AND observed_at <= '2026-03-02T09:32:00Z'",
      [siteId],
    );
    expect(gateway.totals).toEqual({
      accepted: gateway.producedIds.size,
      duplicate: deliveredBeforeCut.rows[0].n + 1,
      conflict: 0,
      quarantined: 0,
      rejected: 0,
    });
    // the replay went out as one batch at 10:07:00 carrying every observation since 09:00
    const replay = gateway.batches.find((b) => b.at.toISOString() === '2026-03-02T10:07:00.000Z')!;
    const observedUpTo1007 = await pool.query(
      "SELECT count(*)::int AS n FROM telemetry_events WHERE site_id = $1 AND observed_at <= '2026-03-02T10:07:00Z'",
      [siteId],
    );
    expect(replay.size).toBe(observedUpTo1007.rows[0].n);
    // one batch per second at most
    const sendTimes = gateway.batches.map((b) => b.at.getTime());
    for (let i = 1; i < sendTimes.length; i++)
      expect(sendTimes[i]! - sendTimes[i - 1]!).toBeGreaterThanOrEqual(1000);
  });
});
