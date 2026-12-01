import { ApiClient, fakeSimClock, setupSite, Simulation } from '@steelview/simulator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LiveService } from '../live/live.service';
import { createTestApp, type TestApp } from '../test/app';

/** A deterministic random source, so the shift is the same on every run. */
function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Step 8.3, headless: the browser's Simulation, tick by tick on the fake clock, against the real API
 * over HTTP. The api and the simulator share the clock, as they share NTP time in the demo.
 */
describe('Simulation over the real API (step 8.3)', () => {
  let t: TestApp;
  let api: ApiClient;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T08:00:00Z');
    await t.app.listen(0, '127.0.0.1');
    api = new ApiClient(fetch, await t.app.getUrl());
  });
  afterAll(() => t.close());

  async function play(sim: Simulation, realMs: number, stepMs = 250) {
    for (
      let elapsed = 0;
      elapsed < realMs && sim.getState().status === 'running';
      elapsed += stepMs
    ) {
      t.clock.advance(stepMs);
      await sim.tick();
    }
  }

  it('normal shift, 10 real minutes at ×60: jobs flow, counts match, nothing to reconcile', async () => {
    t.clock.set('2026-03-02T08:00:00Z');
    const site = (await setupSite(api, 'normal_shift')).site_id;
    const sim = new Simulation({
      api,
      clock: fakeSimClock(t.clock),
      siteId: site,
      scenario: 'normal_shift',
      speed: 60,
      random: seeded(7),
    });
    await play(sim, 10 * 60_000);
    const state = sim.getState();
    expect(state.errors).toEqual([]);

    // what the server counted is what the gateways were told
    const ingest = await api.request<{ machines: unknown[] }>(
      'GET',
      `/v1/sites/${site}/machine-status`,
    );
    expect(ingest.status).toBe(200);
    const rows = await t.app.get(LiveService).computeRows(site);
    expect((rows.get('ingest') as { counts: unknown }).counts).toEqual(state.totals);
    expect(state.totals).toMatchObject({ conflict: 0, quarantined: 0, rejected: 0 });

    // each gateway sent batches, never two within a second
    for (const [gateway, times] of Object.entries(sim.batchTimes())) {
      expect(times.length, gateway).toBeGreaterThan(50); // heartbeats alone give 60 in 10 min
      for (let i = 1; i < times.length; i++)
        expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(1000);
    }

    // jobs went through all three operations; telemetry and confirmations agree for cutting
    const jobs = [...rows.entries()]
      .filter(([k]) => k.startsWith('job:'))
      .map(
        ([, v]) =>
          v as {
            job_id: string;
            operations: {
              op_no: number;
              counted_pcs: number;
              confirmed_good_pcs: number;
              confirmed_rejected_pcs: number;
              planned_qty_pcs: number;
            }[];
          },
      );
    expect(jobs.length).toBeGreaterThanOrEqual(5);
    const cut = jobs.flatMap((j) =>
      j.operations.filter((o) => o.op_no === 10 && o.confirmed_good_pcs > 0),
    );
    expect(cut.length).toBeGreaterThanOrEqual(3);
    for (const o of cut)
      expect(o.counted_pcs).toBe(o.confirmed_good_pcs + o.confirmed_rejected_pcs);
    const painted = jobs.filter(
      (j) => j.operations.find((o) => o.op_no === 30)!.confirmed_good_pcs > 0,
    );
    expect(painted.length).toBeGreaterThanOrEqual(1);
    // QA P2-17: each operation works only the previous operation's good parts
    for (const j of jobs) {
      const ops = [...j.operations].sort((a, b) => a.op_no - b.op_no);
      for (let i = 1; i < ops.length; i++) {
        const done = ops[i]!.confirmed_good_pcs + ops[i]!.confirmed_rejected_pcs;
        if (done > 0)
          expect(done, `${j.job_id} op ${ops[i]!.op_no}`).toBe(ops[i - 1]!.confirmed_good_pcs);
      }
    }

    // parts were made inside sessions only: no no-session parts, no boundary straddles, no gaps
    const rec = rows.get('reconciliation') as { items: { kind: string }[] };
    expect(rec.items).toEqual([]);
  }, 120_000);

  it('brief fixture at ×60 in the tick loop: ends by itself with 42 on J-100 op 10', async () => {
    t.clock.set('2026-03-02T12:00:00Z');
    const site = (await setupSite(api, 'brief_fixture')).site_id;
    const sim = new Simulation({
      api,
      clock: fakeSimClock(t.clock),
      siteId: site,
      scenario: 'brief_fixture',
      speed: 60,
      random: seeded(3),
    });
    const stale: string[] = [];
    for (
      let elapsed = 0;
      elapsed < 5 * 60_000 && sim.getState().status === 'running';
      elapsed += 250
    ) {
      t.clock.advance(250);
      await sim.tick();
      if (elapsed % 5000 === 0) {
        const rows = await api.request<{ machines: { machine_id: string; freshness: string }[] }>(
          'GET',
          `/v1/sites/${site}/machine-status`,
        );
        stale.push(rows.body.machines.find((m) => m.machine_id === 'cutter-01')!.freshness);
      }
    }
    expect(sim.getState().status).toBe('finished');
    expect(sim.getState().errors).toEqual([]);
    const progress = await api.request<{ operations: { op_no: number; counted_pcs: number }[] }>(
      'GET',
      `/v1/jobs/J-100/progress?site=${site}`,
    );
    expect(progress.body.operations.find((o) => o.op_no === 10)!.counted_pcs).toBe(42);
    // STALE was seen during the outage, LIVE at the end
    expect(stale).toContain('STALE');
    // the outage lasts at least 60 s of real time even at ×60: STALE for ~30 s (sampled every 5 s)
    const staleSamples = stale.filter((f) => f === 'STALE').length;
    expect(staleSamples).toBeGreaterThanOrEqual(5);
    expect(staleSamples).toBeLessThanOrEqual(7);
    const end = await api.request<{ machines: { machine_id: string; freshness: string }[] }>(
      'GET',
      `/v1/sites/${site}/machine-status`,
    );
    expect(end.body.machines.find((m) => m.machine_id === 'cutter-01')!.freshness).toBe('LIVE');
    // the timeline explains it: five +8, one reset +2; the replay's duplicates added nothing
    const tl = await api.request<{
      segments: { verdict: string; parts: number }[];
      ingest_receipts: { duplicate: number };
    }>('GET', `/v1/machines/cutter-01/timeline?site=${site}`);
    expect(
      tl.body.segments.filter((s) => s.parts > 0).map((s) => `${s.verdict}+${s.parts}`),
    ).toEqual(['counted+8', 'counted+8', 'counted+8', 'counted+8', 'counted+8', 'reset+2']);
    expect(tl.body.ingest_receipts.duplicate).toBeGreaterThan(10);
  }, 120_000);
});
