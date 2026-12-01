import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { counter, heartbeat, ingest, newSite, state } from '../test/fixtures';

describe('QA P2: timeline reads', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T10:00:00Z');
    http = api(t);
  });
  afterAll(() => t.close());

  const timeline = (site: string, from: string, to = '2026-03-02T10:00:00Z') =>
    http.get(`/v1/machines/cutter-01/timeline?site=${site}&from=${from}&to=${to}`);

  it('P2-8: equal (observed_at, source_sequence) give the same baseline in any arrival order', async () => {
    for (const lowFirst of [true, false]) {
      const site = await newSite(http);
      // two readings with the same stamp and sequence (two adapter runs that collided)
      const [lowId, highId] = [randomUUID(), randomUUID()].sort();
      const low = { ...counter(site, '2026-03-02T08:59:00Z', 10, 5), event_id: lowId! };
      const high = { ...counter(site, '2026-03-02T08:59:00Z', 30, 5), event_id: highId! };
      // separate batches, so the arrival (and physical) order really differs
      for (const e of lowFirst ? [low, high] : [high, low]) await ingest(http, [e]);
      await ingest(http, [counter(site, '2026-03-02T09:00:30Z', 35, 6)]);
      const wide = (await timeline(site, '2026-03-02T08:00:00Z')).body;
      const narrow = (await timeline(site, '2026-03-02T09:00:00Z')).body;
      // timeline order puts the higher event_id last, so 30 is the baseline: 35 − 30 = 5
      expect(wide.segments.at(-1).parts, `lowFirst=${lowFirst}`).toBe(5);
      expect(narrow.parts_counted, `lowFirst=${lowFirst}`).toBe(5);
    }
  });

  it('P2-8: machine status picks the same latest state among ties in any arrival order', async () => {
    for (const lowFirst of [true, false]) {
      const site = await newSite(http);
      const [lowId, highId] = [randomUUID(), randomUUID()].sort();
      const low = { ...state(site, '2026-03-02T09:59:00Z', 'STOPPED', 5), event_id: lowId! };
      const high = { ...state(site, '2026-03-02T09:59:00Z', 'RUNNING', 5), event_id: highId! };
      for (const e of lowFirst ? [low, high] : [high, low]) await ingest(http, [e]);
      const rows = (await http.get(`/v1/sites/${site}/machine-status`)).body.machines;
      const cutter = rows.find((r: { machine_id: string }) => r.machine_id === 'cutter-01');
      expect(cutter.state, `lowFirst=${lowFirst}`).toBe('RUNNING');
    }
  });

  it('P2-9: a gap wholly before `from` is flagged the same as in a wider read', async () => {
    const site = await newSite(http);
    await ingest(http, [
      counter(site, '2026-03-02T08:00:00Z', 10, 1),
      heartbeat(site, '2026-03-02T08:50:00Z', 2),
      heartbeat(site, '2026-03-02T08:59:55Z', 3),
      heartbeat(site, '2026-03-02T09:00:05Z', 4),
      counter(site, '2026-03-02T09:05:00Z', 15, 5),
    ]);
    const wide = (await timeline(site, '2026-03-02T07:00:00Z')).body;
    const narrow = (await timeline(site, '2026-03-02T09:00:00Z')).body;
    expect(wide.segments.at(-1)).toMatchObject({ parts: 5, flags: ['gap'] });
    expect(narrow.segments).toEqual([wide.segments.at(-1)]);
  });

  it('P2-10: `from` in the future without `to`, or from ≥ to, is a 400', async () => {
    const site = await newSite(http);
    const future = await http.get(
      `/v1/machines/cutter-01/timeline?site=${site}&from=2026-03-03T00:00:00Z`,
    );
    expect(future.status).toBe(400);
    expect(future.body.code).toBe('INVALID_RANGE');
    expect((await timeline(site, '2026-03-02T10:00:00Z', '2026-03-02T09:00:00Z')).status).toBe(400);
    expect((await timeline(site, '2026-03-02T09:00:00Z', '2026-03-02T09:00:00Z')).status).toBe(400);
    expect((await timeline(site, '2026-03-02T09:00:00Z')).status).toBe(200);
  });
});
