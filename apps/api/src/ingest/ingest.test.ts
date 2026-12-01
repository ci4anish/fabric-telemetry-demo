import { Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { counter, heartbeat, makeEvent, newSite } from '../test/fixtures';

describe('POST /v1/ingest (step 2.2)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const ingest = (events: unknown[]) => http.post('/v1/ingest', { events });
  const stored = async (eventIds: string[]) =>
    Number(
      (
        await pool.query('SELECT count(*) FROM telemetry_events WHERE event_id = ANY($1)', [
          eventIds,
        ])
      ).rows[0].count,
    );
  const parked = async (site: string) =>
    (
      await pool.query(
        'SELECT kind, event_id, machine_id, reason FROM parked_events WHERE site_id = $1 ORDER BY id',
        [site],
      )
    ).rows;
  const receipts = async (site: string) =>
    Object.fromEntries(
      (
        await pool.query<{ status: string; n: string }>(
          'SELECT status, sum(count) AS n FROM ingest_receipts WHERE site_id = $1 GROUP BY status',
          [site],
        )
      ).rows.map((r) => [r.status, Number(r.n)]),
    );

  beforeAll(async () => {
    t = await createTestApp('2026-03-02T09:30:00Z');
    http = api(t);
  });
  afterAll(async () => {
    await t.close();
    await pool.end();
  });

  describe('PRD 1.4 dedup table', () => {
    it('new event_id → accepted and stored', async () => {
      const site = await newSite(http);
      const e = counter(site, '2026-03-02T09:05:00Z', 0, 1);
      const res = await ingest([e]);
      expect(res.status).toBe(200);
      expect(res.body.results).toEqual([{ index: 0, event_id: e.event_id, status: 'accepted' }]);
      expect(await stored([e.event_id])).toBe(1);
    });

    it('a heartbeat is stored with its value as JSON null', async () => {
      const site = await newSite(http);
      const h = heartbeat(site, '2026-03-02T09:05:10Z', 1);
      expect((await ingest([h])).body.results[0].status).toBe('accepted');
      const row = await pool.query(
        'SELECT value, jsonb_typeof(value) AS t FROM telemetry_events WHERE event_id = $1',
        [h.event_id],
      );
      expect(row.rows[0]).toEqual({ value: null, t: 'null' });
      expect((await ingest([h])).body.results[0].status).toBe('duplicate');
    });

    it('same event_id, same content → duplicate, nothing stored twice', async () => {
      const site = await newSite(http);
      const e = counter(site, '2026-03-02T09:05:00Z', 8, 2);
      await ingest([e]);
      const again = await ingest([e]);
      expect(again.body.results[0]).toMatchObject({ status: 'duplicate', event_id: e.event_id });
      expect(await stored([e.event_id])).toBe(1);
    });

    it('same content in another key order and timestamp spelling is still a duplicate', async () => {
      const site = await newSite(http);
      const e = counter(site, '2026-03-02T09:05:00Z', 8, 2);
      await ingest([e]);
      const reordered = Object.fromEntries(
        Object.entries({ ...e, observed_at: '2026-03-02T10:05:00+01:00' }).reverse(),
      );
      expect((await ingest([reordered])).body.results[0].status).toBe('duplicate');
    });

    it('same event_id, different content → conflict with a warning; the stored event stays', async () => {
      const site = await newSite(http);
      const warn = vi.spyOn(Logger.prototype, 'warn');
      const e = counter(site, '2026-03-02T09:05:00Z', 8, 2);
      await ingest([e]);
      const res = await ingest([{ ...e, value: 9 }]);
      expect(res.body.results[0]).toMatchObject({ status: 'conflict', event_id: e.event_id });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(e.event_id));
      const row = await pool.query('SELECT value FROM telemetry_events WHERE event_id = $1', [
        e.event_id,
      ]);
      expect(row.rows[0].value).toBe(8);
      warn.mockRestore();
    });
  });

  describe('value shapes (PRD 1.6)', () => {
    it('parts_count "abc" and -3 and an unknown state value are rejected', async () => {
      const site = await newSite(http);
      const res = await ingest([
        makeEvent(site, { value: 'abc' }),
        makeEvent(site, { value: -3 }),
        makeEvent(site, { signal: 'state', unit: 'state', value: 'DANCING' }),
      ]);
      expect(res.body.results.map((r: { status: string }) => r.status)).toEqual([
        'rejected',
        'rejected',
        'rejected',
      ]);
      expect(res.body.results[0].reason).toBe('invalid_value');
      expect((await parked(site)).map((p) => p.kind)).toEqual(['rejected', 'rejected', 'rejected']);
    });

    it('observed_at more than 1 min ahead of server time is rejected; exactly 1 min is accepted', async () => {
      const site = await newSite(http);
      const res = await ingest([
        counter(site, '2026-03-02T09:31:00.001Z', 1, 1),
        counter(site, '2026-03-02T09:31:00.000Z', 1, 2),
      ]);
      expect(
        res.body.results.map((r: { status: string; reason?: string }) => r.reason ?? r.status),
      ).toEqual(['observed_at_in_future', 'accepted']);
    });
  });

  describe('in-batch duplicates and receipts', () => {
    it('the same event twice in one batch is stored once: one accepted, one duplicate', async () => {
      const site = await newSite(http);
      const e = counter(site, '2026-03-02T09:20:00Z', 24, 4);
      const res = await ingest([e, e]);
      expect(res.body.results.map((r: { status: string }) => r.status)).toEqual([
        'accepted',
        'duplicate',
      ]);
      expect(await stored([e.event_id])).toBe(1);
    });

    it('a different copy of an id in the same batch is a conflict', async () => {
      const site = await newSite(http);
      const e = counter(site, '2026-03-02T09:20:00Z', 24, 4);
      const res = await ingest([e, { ...e, value: 25 }]);
      expect(res.body.results.map((r: { status: string }) => r.status)).toEqual([
        'accepted',
        'conflict',
      ]);
    });

    it('receipts sum to the per-event statuses, per machine', async () => {
      const site = await newSite(http);
      const a = counter(site, '2026-03-02T09:00:00Z', 0, 1);
      const b = counter(site, '2026-03-02T09:00:00Z', 0, 1, 'welder-01');
      const batch = [
        a,
        a,
        b,
        { ...b, value: 5 },
        makeEvent(site, { signal: 'spindle_temp', unit: 'C', value: 81 }),
        makeEvent(site, { machine_id: 'press-09' }),
        makeEvent(site, { value: 'abc' }),
      ];
      const res = await ingest(batch);
      expect(res.body.counts).toEqual({
        accepted: 2,
        duplicate: 1,
        conflict: 1,
        quarantined: 2,
        rejected: 1,
      });
      expect(await receipts(site)).toEqual(res.body.counts);
      const perMachine = await pool.query(
        "SELECT machine_id, status, count FROM ingest_receipts WHERE site_id = $1 AND machine_id = 'cutter-01' ORDER BY status",
        [site],
      );
      expect(perMachine.rows).toEqual([
        { machine_id: 'cutter-01', status: 'accepted', count: 1 },
        { machine_id: 'cutter-01', status: 'duplicate', count: 1 },
        { machine_id: 'cutter-01', status: 'quarantined', count: 1 },
        { machine_id: 'cutter-01', status: 'rejected', count: 1 },
      ]);
    });
  });

  describe('quarantine (PRD 1.5)', () => {
    it('unknown signal → quarantined with the signal in the reason', async () => {
      const site = await newSite(http);
      const res = await ingest([makeEvent(site, { signal: 'spindle_temp', unit: 'C', value: 81 })]);
      expect(res.body.results[0]).toMatchObject({
        status: 'quarantined',
        reason: 'unknown_signal: spindle_temp',
      });
      expect(await parked(site)).toMatchObject([
        { kind: 'quarantined', reason: 'unknown_signal: spindle_temp' },
      ]);
    });

    it('unregistered machine → quarantined', async () => {
      const site = await newSite(http);
      const res = await ingest([makeEvent(site, { machine_id: 'press-09' })]);
      expect(res.body.results[0]).toMatchObject({
        status: 'quarantined',
        reason: 'unknown_machine',
      });
      expect(await parked(site)).toMatchObject([
        { kind: 'quarantined', machine_id: 'press-09', reason: 'unknown_machine' },
      ]);
    });

    it('a replayed quarantined or rejected event creates no second parked row', async () => {
      const site = await newSite(http);
      const q = makeEvent(site, { signal: 'spindle_temp', unit: 'C', value: 81 });
      const r = makeEvent(site, { value: -3 });
      await ingest([q, r]);
      const replay = await ingest([q, r, q]);
      expect(replay.body.results.map((x: { status: string }) => x.status)).toEqual([
        'quarantined',
        'rejected',
        'quarantined',
      ]);
      expect(await parked(site)).toHaveLength(2);
    });
  });

  it('a malformed event does not fail the rest of the batch', async () => {
    const site = await newSite(http);
    const good = counter(site, '2026-03-02T09:00:00Z', 0, 1);
    const res = await ingest([42, { event_id: 'not-a-uuid', site_id: site }, null, good]);
    expect(res.status).toBe(200);
    expect(res.body.results.map((x: { status: string }) => x.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
      'accepted',
    ]);
    expect(res.body.results[1]).toMatchObject({ reason: 'invalid_envelope', event_id: null });
    expect(res.body.results[1].errors.length).toBeGreaterThan(0);
    expect(await stored([good.event_id])).toBe(1);
  });

  it('a request without an events array is a 400 for the whole request', async () => {
    expect((await http.post('/v1/ingest', { evnts: [] })).status).toBe(400);
    expect((await http.post('/v1/ingest', { events: [] })).status).toBe(400);
  });

  it('the same batch sent twice in parallel stores each event once', async () => {
    const site = await newSite(http);
    const batch = Array.from({ length: 50 }, (_, i) =>
      counter(
        site,
        new Date(Date.parse('2026-03-02T09:00:00Z') + i * 10_000).toISOString(),
        i,
        i + 1,
      ),
    );
    const [r1, r2] = await Promise.all([ingest(batch), ingest(batch)]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(await stored(batch.map((e) => e.event_id))).toBe(50);
    for (let i = 0; i < batch.length; i++) {
      const statuses = [r1.body.results[i].status, r2.body.results[i].status].sort();
      expect(statuses).toEqual(['accepted', 'duplicate']);
    }
  });
});
