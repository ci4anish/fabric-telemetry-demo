import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { counter, heartbeat, ingest, scan, shopSite } from '../test/fixtures';

const T = (hhmmss: string) => `2026-03-02T${hhmmss}Z`;

/** Heartbeats every 10 s in [from, to] for cutter-01, sequences from `seq`. */
const beats = (site: string, from: string, to: string, seq: number) => {
  const out = [];
  for (let t = Date.parse(T(from)); t <= Date.parse(T(to)); t += 10_000)
    out.push(heartbeat(site, new Date(t).toISOString(), seq++));
  return out;
};

describe('attribution and reconciliation over the API (step 4.3)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T08:00:00Z');
    http = api(t);
  });
  afterAll(() => t.close());

  it('boundary, no-session, gap and implausible cases as one shift; the list has no write endpoint', async () => {
    const site = await shopSite(http, [
      { machine_id: 'cutter-01', name: 'Cutter', max_parts_per_minute: 10 },
    ]);
    // 08:00–08:10 parts without a session (4 parts)
    t.clock.set(T('08:10:30'));
    await ingest(http, [
      ...beats(site, '08:00:00', '08:10:00', 1000),
      counter(site, T('08:00:00'), 0, 1),
      counter(site, T('08:10:00'), 4, 2),
    ]);
    // J-100 opens 08:12; the 08:10→08:15 segment straddles the boundary with 3 parts
    t.clock.set(T('08:12:00'));
    const s100 = await scan(http, site, 'cutter-01', 'J-100', 10, 'ivan');
    t.clock.set(T('08:30:30'));
    await ingest(http, [
      ...beats(site, '08:10:10', '08:20:00', 2000),
      counter(site, T('08:15:00'), 7, 3),
      counter(site, T('08:20:00'), 17, 4),
      // silence 08:20–08:30 (no heartbeats): a gap, its 10 parts still counted
      counter(site, T('08:30:00'), 27, 5),
    ]);
    // 08:30→08:31: +500 in 1 min at max 10/min: implausible, still counted
    t.clock.set(T('08:31:05'));
    await ingest(http, [
      ...beats(site, '08:30:10', '08:31:00', 3000),
      counter(site, T('08:31:00'), 527, 6),
    ]);

    const rec = await http.get(`/v1/sites/${site}/reconciliation`);
    expect(rec.status).toBe(200);
    expect(
      rec.body.items.map((i: Record<string, unknown>) => [
        i.kind,
        i.parts,
        (i.session as { job_id?: string } | null)?.job_id ?? null,
      ]),
    ).toEqual([
      ['no_session', 4, null],
      ['implausible', 500, 'J-100'],
      ['gap', 10, 'J-100'],
      ['session_boundary', 3, 'J-100'],
    ]);
    expect(rec.body.items[0].prefill).toEqual({
      operation_id: null,
      job_id: null,
      op_no: null,
      session_id: null,
      good_pcs: 4,
    });
    expect(rec.body.items[3].prefill).toMatchObject({
      operation_id: s100.body.session.operation_id,
      good_pcs: 3,
    });

    // counted parts of J-100 op 10: 3 (boundary, credited to the later reading) + 10 + 10 + 500, nothing from 08:00–08:10
    const rows = await http.get(`/v1/sites/${site}/machine-status`);
    expect(rows.body.machines[0].session).toMatchObject({
      job_id: 'J-100',
      parts_counted: 523,
      possibly_incomplete: false,
    });

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      const res = await t.app.inject({
        method,
        url: `/v1/sites/${site}/reconciliation`,
        payload: {},
      });
      expect(res.statusCode).toBe(404);
    }
  });

  it('a session open longer than 12 h is badged; a stale machine marks its count possibly incomplete', async () => {
    const site = await shopSite(http);
    t.clock.set(T('08:00:00'));
    await scan(http, site, 'cutter-01', 'J-100', 10, 'ivan');
    await ingest(http, [heartbeat(site, T('08:00:00'), 1)]);
    let row = (await http.get(`/v1/sites/${site}/machine-status`)).body.machines.find(
      (m: { machine_id: string }) => m.machine_id === 'cutter-01',
    );
    expect(row.session).toMatchObject({ open_over_12h: false, possibly_incomplete: false });
    t.clock.set('2026-03-02T20:00:01Z');
    row = (await http.get(`/v1/sites/${site}/machine-status`)).body.machines.find(
      (m: { machine_id: string }) => m.machine_id === 'cutter-01',
    );
    expect(row).toMatchObject({
      freshness: 'STALE',
      session: { open_over_12h: true, possibly_incomplete: true },
    });
  });
});
