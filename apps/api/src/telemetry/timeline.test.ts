import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { briefEnvelopes, counter, heartbeat, ingest, newSite } from '../test/fixtures';
import { buildTimeline, type TimelineEvent } from './build-timeline';
import { timelineDto } from './serialize';

describe('GET /v1/machines/:id/timeline (step 3.2)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T10:08:00Z');
    http = api(t);
  });
  afterAll(() => t.close());

  it('returns the same result as the pure function over the stored events', async () => {
    const site = await newSite(http);
    const envelopes = briefEnvelopes(site);
    const res = await ingest(http, envelopes);
    expect(res.counts).toMatchObject({ accepted: envelopes.length - 1, duplicate: 1 });

    const from = '2026-03-02T09:00:00.000Z';
    const to = '2026-03-02T10:10:00.000Z';
    const tl = await http.get(`/v1/machines/cutter-01/timeline?site=${site}&from=${from}&to=${to}`);
    expect(tl.status).toBe(200);

    const events: TimelineEvent[] = envelopes.map((e) => ({
      event_id: e.event_id,
      adapter_instance_id: e.adapter_instance_id,
      source_sequence: e.source_sequence,
      observed_at: new Date(e.observed_at),
      signal: e.signal as TimelineEvent['signal'],
      value: e.value,
      quality: e.quality,
    }));
    const pure = buildTimeline(
      {
        machine_id: 'cutter-01',
        from: new Date(from),
        to: new Date(to),
        baseline: null,
        initialState: null,
        lastBefore: null,
      },
      events,
      { gapThresholdMs: 30_000, maxPartsPerMinute: null },
    );
    expect(tl.body).toEqual(timelineDto(site, pure, tl.body.ingest_receipts));
    expect(tl.body.parts_counted).toBe(42);
    expect(tl.body.ingest_receipts).toMatchObject({ accepted: envelopes.length - 1, duplicate: 1 });
  });

  it('reads the baseline and initial state from before `from` (queries 2 and 3)', async () => {
    const site = await newSite(http);
    await ingest(http, [
      counter(site, '2026-03-02T08:50:00Z', 40, 1),
      { ...counter(site, '2026-03-02T08:55:00Z', 99, 2), quality: 'bad' },
      {
        ...heartbeat(site, '2026-03-02T08:56:00Z', 3),
        signal: 'state',
        unit: 'state',
        value: 'RUNNING',
      },
      heartbeat(site, '2026-03-02T09:00:05Z', 4),
      counter(site, '2026-03-02T09:00:10Z', 45, 5),
    ]);
    const tl = await http.get(
      `/v1/machines/cutter-01/timeline?site=${site}&from=2026-03-02T09:00:00Z&to=2026-03-02T10:00:00Z`,
    );
    expect(tl.body.segments).toMatchObject([{ verdict: 'counted', parts: 5, from: { value: 40 } }]);
    expect(tl.body.state_intervals).toEqual([
      { state: 'RUNNING', from: '2026-03-02T09:00:00.000Z', to: null },
    ]);
  });

  it('query 4 over stored events: a gap that started before `from` is flagged', async () => {
    const site = await newSite(http);
    await ingest(http, [
      heartbeat(site, '2026-03-02T08:58:50Z', 1),
      counter(site, '2026-03-02T08:59:00Z', 10, 2),
      // silence 08:59:00 → 09:00:20 (80 s), across the range start at 09:00
      heartbeat(site, '2026-03-02T09:00:20Z', 3),
      heartbeat(site, '2026-03-02T09:00:30Z', 4),
      heartbeat(site, '2026-03-02T09:00:40Z', 5),
      heartbeat(site, '2026-03-02T09:00:50Z', 6),
      counter(site, '2026-03-02T09:01:00Z', 15, 7),
    ]);
    const read = async (from: string) =>
      (
        await http.get(
          `/v1/machines/cutter-01/timeline?site=${site}&from=${from}&to=2026-03-02T10:00:00Z`,
        )
      ).body;
    const fromNine = await read('2026-03-02T09:00:00Z');
    expect(fromNine.segments).toMatchObject([
      { verdict: 'counted', parts: 5, flags: ['gap'], max_hole_ms: 80_000 },
    ]);
    expect(fromNine.flagged_segments).toHaveLength(1);
    // the range start does not change the verdict
    expect((await read('2026-03-02T08:00:00Z')).segments[1]).toMatchObject({
      parts: 5,
      flags: ['gap'],
      max_hole_ms: 80_000,
    });
    // a range with no events reports the last observation before it
    const silent = await http.get(
      `/v1/machines/cutter-01/timeline?site=${site}&from=2026-03-02T09:30:00Z&to=2026-03-02T09:40:00Z`,
    );
    expect(silent.body).toMatchObject({ event_count: 0, last_seen_at: '2026-03-02T09:01:00.000Z' });
  });

  it('defaults to the last 24 h; 404 for an unknown machine; 400 for a bad range or a missing site', async () => {
    const site = await newSite(http);
    const tl = await http.get(`/v1/machines/cutter-01/timeline?site=${site}`);
    expect(tl.body).toMatchObject({
      from: '2026-03-01T10:09:00.000Z',
      to: '2026-03-02T10:09:00.000Z',
      parts_counted: 0,
    });
    expect((await http.get(`/v1/machines/press-09/timeline?site=${site}`)).status).toBe(404);
    expect((await http.get('/v1/machines/cutter-01/timeline')).status).toBe(400);
    expect(
      (
        await http.get(
          `/v1/machines/cutter-01/timeline?site=${site}&from=2026-03-02T10:00:00Z&to=2026-03-02T09:00:00Z`,
        )
      ).status,
    ).toBe(400);
  });
});
