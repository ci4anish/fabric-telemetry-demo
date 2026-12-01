import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { counter, heartbeat, ingest, newSite, state } from '../test/fixtures';

describe('machine status read model (step 3.3)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T09:00:00Z');
    http = api(t);
  });
  afterAll(() => t.close());

  const status = async (site: string, machine = 'cutter-01') =>
    (
      (await http.get(`/v1/sites/${site}/machine-status`)).body.machines as { machine_id: string }[]
    ).find((m) => m.machine_id === machine) as Record<string, unknown>;

  it('a registered machine without events is NO DATA, with no state', async () => {
    const site = await newSite(http);
    const res = await http.get(`/v1/sites/${site}/machine-status`);
    expect(res.body.machines).toHaveLength(4);
    expect(await status(site)).toEqual({
      machine_id: 'cutter-01',
      name: 'Plasma cutter 1',
      freshness: 'NO DATA',
      last_seen_at: null,
      state: null,
      state_since: null,
      data_quality: null,
      session: null,
    });
  });

  it('an event at T is LIVE until T + 30 s, then STALE', async () => {
    const site = await newSite(http);
    t.clock.set('2026-03-02T09:00:00Z');
    await ingest(http, [heartbeat(site, '2026-03-02T09:00:00Z', 1)]);
    expect(await status(site)).toMatchObject({
      freshness: 'LIVE',
      last_seen_at: '2026-03-02T09:00:00.000Z',
    });
    t.clock.set('2026-03-02T09:00:30Z');
    expect((await status(site)).freshness).toBe('LIVE');
    t.clock.set('2026-03-02T09:00:30.001Z');
    expect((await status(site)).freshness).toBe('STALE');
  });

  it('replayed old events do not make it LIVE; a fresh observation does', async () => {
    const site = await newSite(http);
    t.clock.set('2026-03-02T09:32:00Z');
    await ingest(http, [state(site, '2026-03-02T09:32:00Z', 'RUNNING', 1)]);
    t.clock.set('2026-03-02T10:07:00Z');
    expect(await status(site)).toMatchObject({
      freshness: 'STALE',
      state: 'RUNNING',
      last_seen_at: '2026-03-02T09:32:00.000Z',
    });
    // the buffered backlog arrives: 35 minutes of old heartbeats
    const backlog = Array.from({ length: 200 }, (_, i) =>
      heartbeat(
        site,
        new Date(Date.parse('2026-03-02T09:32:10Z') + i * 10_000).toISOString(),
        i + 2,
      ),
    );
    await ingest(http, backlog);
    expect((await status(site)).freshness).toBe('STALE');
    await ingest(http, [heartbeat(site, '2026-03-02T10:06:55Z', 300)]);
    expect(await status(site)).toMatchObject({
      freshness: 'LIVE',
      last_seen_at: '2026-03-02T10:06:55.000Z',
    });
  });

  it('current state is the latest good state by observed_at, even when it arrives first', async () => {
    const site = await newSite(http);
    t.clock.set('2026-03-02T09:40:00Z');
    await ingest(http, [state(site, '2026-03-02T09:32:00Z', 'RUNNING', 3)]);
    await ingest(http, [
      state(site, '2026-03-02T09:05:00Z', 'RUNNING', 1),
      state(site, '2026-03-02T09:31:00Z', 'STOPPED', 2),
      state(site, '2026-03-02T09:35:00Z', 'RUNNING', 4), // a repeated report does not move "since"
      { ...state(site, '2026-03-02T09:36:00Z', 'IDLE', 5), quality: 'bad' },
    ]);
    expect(await status(site)).toMatchObject({
      state: 'RUNNING',
      state_since: '2026-03-02T09:32:00.000Z',
    });
  });

  it('data-quality badge: the latest counter reading is not good, since the first bad one', async () => {
    const site = await newSite(http);
    t.clock.set('2026-03-02T09:30:00Z');
    await ingest(http, [
      counter(site, '2026-03-02T09:20:00Z', 24, 1),
      { ...counter(site, '2026-03-02T09:22:00Z', 99, 2), quality: 'bad' },
      { ...counter(site, '2026-03-02T09:25:00Z', 98, 3), quality: 'uncertain' },
    ]);
    expect((await status(site)).data_quality).toEqual({
      quality: 'uncertain',
      since: '2026-03-02T09:22:00.000Z',
    });
    await ingest(http, [counter(site, '2026-03-02T09:28:00Z', 32, 4)]);
    expect((await status(site)).data_quality).toBeNull();
  });
});
