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
    expect(byLabel['counter 40']).toMatchObject({ freshness: 'LIVE' });
    expect(byLabel['counter 2 (buffered)']).toMatchObject({
      freshness: 'STALE',
      last_seen_at: '2026-03-02T09:32:00.000Z',
    });
    expect(byLabel['during the outage']).toMatchObject({
      at: '09:40:00',
      freshness: 'STALE',
      last_seen_at: '2026-03-02T09:32:00.000Z',
    });
    // at 10:07 the restore has not been flushed yet: still stale
    expect(byLabel['link restored']).toMatchObject({ freshness: 'STALE' });
    const now = await api.request<{ machines: { freshness: string; last_seen_at: string }[] }>(
      'GET',
      `/v1/sites/${siteId}/machine-status`,
    );
    expect(now.body.machines[0]).toMatchObject({
      freshness: 'LIVE',
      last_seen_at: '2026-03-02T10:07:20.000Z',
    });
    // every step while the link was cut saw STALE, every step before it LIVE
    const cut = freshness.findIndex((f) => f.label === 'link cut');
    const restored = freshness.findIndex((f) => f.label === 'link restored');
    // the session opens at 09:00 before the first heartbeat goes out: NO DATA, then LIVE until the cut
    expect(freshness[0]).toMatchObject({ label: 'session opened', freshness: 'NO DATA' });
    expect(freshness.slice(1, cut).every((f) => f.freshness === 'LIVE')).toBe(true);
    expect(freshness.slice(cut + 1, restored + 1).every((f) => f.freshness === 'STALE')).toBe(true);
  });

  it('no duplicate rows: stored rows = distinct observations; repeats were answered `duplicate`', async () => {
    const rows = await pool.query(
      'SELECT count(*)::int AS n, count(DISTINCT event_id)::int AS d FROM telemetry_events WHERE site_id = $1',
      [siteId],
    );
    expect(rows.rows[0]).toEqual({ n: gateway.producedIds.size, d: gateway.producedIds.size });
    // 09:20 reading twice in one batch (1) + the 09:32 batch replayed after its lost response (heartbeat + RUNNING)
    expect(gateway.totals).toMatchObject({
      duplicate: 3,
      conflict: 0,
      quarantined: 0,
      rejected: 0,
    });
    // the 09:32 batch (2 events) was stored, but its response was lost: the gateway only ever heard
    // `duplicate` for those two, so its own `accepted` count is 2 short of what the server stored
    expect(gateway.totals.accepted).toBe(gateway.producedIds.size - 2);
    expect(gateway.batches.filter((b) => b.counts === null)).toMatchObject([{ size: 2 }]);
    // one batch per second at most
    const sendTimes = gateway.batches.map((b) => b.at.getTime());
    for (let i = 1; i < sendTimes.length; i++)
      expect(sendTimes[i]! - sendTimes[i - 1]!).toBeGreaterThanOrEqual(1000);
  });
});
