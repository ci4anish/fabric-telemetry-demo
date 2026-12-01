import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { counter, heartbeat, ingest, newSite } from '../test/fixtures';
import { sseClient } from '../test/sse';
import { LiveService } from './live.service';

const machine = (rows: Record<string, { freshness?: string }>, id = 'cutter-01') =>
  rows[`machine:${id}`]!;

describe('SSE per site, driven tick by tick (step 7.1)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  let base: string;
  let live: LiveService;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T09:00:00Z'); // no automatic ticker: the test calls tick()
    await t.app.listen(0, '127.0.0.1');
    base = await t.app.getUrl();
    http = api(t);
    live = t.app.get(LiveService);
  });
  afterAll(() => t.close());

  it('a new client gets a full snapshot: every machine, job, ingest and reconciliation row', async () => {
    const site = await newSite(http);
    const sse = await sseClient(`${base}/v1/sites/${site}/stream`);
    expect(sse.status).toBe(200);
    const snap = await sse.next('snapshot');
    expect(Object.keys(snap.data.rows).sort()).toEqual([
      'ingest',
      'machine:cutter-01',
      'machine:cutter-02',
      'machine:paint-01',
      'machine:welder-01',
      'reconciliation',
    ]);
    expect(machine(snap.data.rows)).toMatchObject({ freshness: 'NO DATA' });
    await sse.close();
    expect((await fetch(`${base}/v1/sites/run-nope0000/stream`)).status).toBe(404);
  });

  it('20 ingest batches within one tick → one recomputation and one push with only the changed rows', async () => {
    const site = await newSite(http);
    const sse = await sseClient(`${base}/v1/sites/${site}/stream`);
    await sse.next('snapshot');
    const recomputed = live.recomputations.get(site)!;
    t.clock.set('2026-03-02T09:00:30Z');
    for (let i = 0; i < 20; i++) {
      await ingest(http, [
        heartbeat(
          site,
          new Date(Date.parse('2026-03-02T09:00:10Z') + i * 1000).toISOString(),
          i + 1,
        ),
      ]);
    }
    // writers notify nobody: nothing was recomputed or pushed yet
    expect(live.recomputations.get(site)).toBe(recomputed);
    expect(sse.count('changes')).toBe(0);
    const mark = sse.events.length;
    await live.tick();
    const changes = await sse.next('changes', 5000, () => true, mark);
    expect(live.recomputations.get(site)).toBe(recomputed + 1);
    expect(live.pushes.get(site)).toBe(1);
    expect(sse.count('changes')).toBe(1);
    expect(Object.keys(changes.data.rows).sort()).toEqual(['ingest', 'machine:cutter-01']);
    expect(machine(changes.data.rows)).toMatchObject({
      freshness: 'LIVE',
      last_seen_at: '2026-03-02T09:00:29.000Z',
    });
    expect(changes.data.rows.ingest.counts.accepted).toBe(20);
    // a tick with nothing new pushes no changes, only a heartbeat
    const beats = sse.count('heartbeat');
    const mark2 = sse.events.length;
    await live.tick();
    await sse.next('heartbeat', 5000, () => true, mark2);
    expect(sse.count('changes')).toBe(1);
    expect(sse.count('heartbeat')).toBe(beats + 1);
    await sse.close();
  });

  it('with the clock moved 31 s, the STALE transition is pushed without any new event', async () => {
    const site = await newSite(http);
    t.clock.set('2026-03-02T10:00:00Z');
    await ingest(http, [counter(site, '2026-03-02T10:00:00Z', 0, 1)]);
    const sse = await sseClient(`${base}/v1/sites/${site}/stream`);
    expect(machine((await sse.next('snapshot')).data.rows)).toMatchObject({ freshness: 'LIVE' });
    t.clock.advance(31_000);
    const mark = sse.events.length;
    await live.tick();
    const changes = await sse.next('changes', 5000, () => true, mark);
    expect(Object.keys(changes.data.rows)).toEqual(['machine:cutter-01']);
    expect(machine(changes.data.rows)).toMatchObject({
      freshness: 'STALE',
      last_seen_at: '2026-03-02T10:00:00.000Z',
    });
    await sse.close();
  });

  it('a site with no connected client is not recomputed; a client that left stops its recomputation', async () => {
    const watched = await newSite(http);
    const unwatched = await newSite(http);
    await ingest(http, [counter(unwatched, '2026-03-02T10:00:30Z', 0, 1)]);
    const sse = await sseClient(`${base}/v1/sites/${watched}/stream`);
    await sse.next('snapshot');
    await live.tick();
    await live.tick();
    expect(live.recomputations.get(watched)).toBe(3); // snapshot + 2 ticks
    expect(live.recomputations.has(unwatched)).toBe(false);
    await sse.close();
    for (let i = 0; i < 50 && live.connectedSites().includes(watched); i++)
      await new Promise((r) => setTimeout(r, 20));
    await live.tick();
    expect(live.recomputations.get(watched)).toBe(3);
  });

  it('two clients of one site share one recomputation per tick; another site’s changes never reach them', async () => {
    const site = await newSite(http);
    const other = await newSite(http);
    const [a, b, c] = await Promise.all([
      sseClient(`${base}/v1/sites/${site}/stream`),
      sseClient(`${base}/v1/sites/${site}/stream`),
      sseClient(`${base}/v1/sites/${other}/stream`),
    ]);
    await Promise.all([a.next('snapshot'), b.next('snapshot'), c.next('snapshot')]);
    const before = live.recomputations.get(site)!;
    t.clock.set('2026-03-02T10:01:00Z');
    await ingest(http, [counter(site, '2026-03-02T10:01:00Z', 5, 1)]);
    const [ma, mb] = [a.events.length, b.events.length];
    await live.tick();
    await Promise.all([
      a.next('changes', 5000, () => true, ma),
      b.next('changes', 5000, () => true, mb),
    ]);
    expect(live.recomputations.get(site)).toBe(before + 1);
    await c.next('heartbeat', 5000, () => true, 1);
    expect(c.count('changes')).toBe(0);
    await Promise.all([a.close(), b.close(), c.close()]);
  });
});

describe('SSE with the real 2 s ticker (step 7.1)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T09:00:00Z', { liveTickMs: 2000 });
    await t.app.listen(0, '127.0.0.1');
  });
  afterAll(() => t.close());

  it('a change arrives within 5 s of an ingest', async () => {
    const http = api(t);
    const site = await newSite(http);
    const sse = await sseClient(`${await t.app.getUrl()}/v1/sites/${site}/stream`);
    await sse.next('snapshot');
    for (let round = 0; round < 3; round++) {
      t.clock.set(new Date(Date.parse('2026-03-02T09:00:00Z') + round * 60_000));
      const sentAt = Date.now();
      await ingest(http, [counter(site, t.clock.now().toISOString(), round * 10, round + 1)]);
      const changes = await sse.next(
        'changes',
        5000,
        (e) => e.data.rows['machine:cutter-01'] !== undefined && e.receivedAt >= sentAt,
      );
      expect(changes.receivedAt - sentAt).toBeLessThan(5000);
      expect(changes.data.rows['machine:cutter-01'].last_seen_at).toBe(t.clock.now().toISOString());
    }
    await sse.close();
  }, 20_000);
});
