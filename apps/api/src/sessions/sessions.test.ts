import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { scan, shopSite } from '../test/fixtures';

describe('sessions (step 4.2)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T09:00:00Z');
    http = api(t);
  });
  afterAll(async () => {
    await t.close();
    await pool.end();
  });

  it('opens at server time and returns 201', async () => {
    const site = await shopSite(http);
    t.clock.set('2026-03-02T09:00:00Z');
    const res = await scan(http, site, 'cutter-01', 'J-100', 10, 'ivan');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      session: {
        machine_id: 'cutter-01',
        job_id: 'J-100',
        op_no: 10,
        operator_name: 'Ivan',
        opened_at: '2026-03-02T09:00:00.000Z',
        closed_at: null,
      },
      closed_previous: null,
    });
  });

  it('opening again with the same machine, operation and operator returns the open session and closes nothing', async () => {
    const site = await shopSite(http);
    t.clock.set('2026-03-02T09:00:00Z');
    const first = await scan(http, site, 'cutter-01', 'J-100', 10, 'ivan');
    t.clock.set('2026-03-02T09:00:03Z');
    const again = await scan(http, site, 'cutter-01', 'J-100', 10, 'ivan');
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ session: first.body.session, closed_previous: null });
    const rows = await pool.query('SELECT count(*)::int AS n FROM sessions WHERE site_id = $1', [
      site,
    ]);
    expect(rows.rows[0].n).toBe(1);
  });

  it('a new scan auto-closes the open session at the scan time and reports it', async () => {
    const site = await shopSite(http);
    t.clock.set('2026-03-02T09:00:00Z');
    const first = await scan(http, site, 'cutter-01', 'J-100', 10, 'ivan');
    t.clock.set('2026-03-02T11:20:00Z');
    const second = await scan(http, site, 'cutter-01', 'J-101', 10, 'petro');
    expect(second.status).toBe(201);
    expect(second.body.session).toMatchObject({
      job_id: 'J-101',
      operator_name: 'Petro',
      opened_at: '2026-03-02T11:20:00.000Z',
    });
    expect(second.body.closed_previous).toMatchObject({
      session_id: first.body.session.session_id,
      job_id: 'J-100',
      operator_name: 'Ivan',
      opened_at: '2026-03-02T09:00:00.000Z',
      closed_at: '2026-03-02T11:20:00.000Z',
      closed_by: 'petro',
      close_reason: 'replaced_by_new_scan',
    });
    // another operator on the same operation also replaces it
    t.clock.set('2026-03-02T11:30:00Z');
    const third = await scan(http, site, 'cutter-01', 'J-101', 10, 'ivan');
    expect(third.body.closed_previous).toMatchObject({
      operator_id: 'petro',
      close_reason: 'replaced_by_new_scan',
    });
  });

  it('two parallel opens on one machine never produce overlapping sessions', async () => {
    for (let round = 0; round < 10; round++) {
      const site = await shopSite(http);
      t.clock.set('2026-03-02T09:00:00Z');
      const results = await Promise.all([
        scan(http, site, 'cutter-01', 'J-100', 10, 'ivan'),
        scan(http, site, 'cutter-01', 'J-101', 10, 'petro'),
        scan(http, site, 'cutter-01', 'J-100', 10, 'petro'),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 201, 201]);
      const overlaps = await pool.query(
        `SELECT count(*)::int AS n FROM sessions a JOIN sessions b
           ON a.site_id = b.site_id AND a.machine_id = b.machine_id AND a.session_id < b.session_id
          WHERE a.site_id = $1 AND tstzrange(a.opened_at, a.closed_at) && tstzrange(b.opened_at, b.closed_at)`,
        [site],
      );
      expect(overlaps.rows[0].n).toBe(0);
      const open = await pool.query(
        'SELECT count(*)::int AS n FROM sessions WHERE site_id = $1 AND closed_at IS NULL',
        [site],
      );
      expect(open.rows[0].n).toBe(1);
    }
  });

  it('the database refuses overlapping sessions even without the service', async () => {
    const site = await shopSite(http);
    const opened = await scan(http, site, 'cutter-01', 'J-100', 10, 'ivan');
    await expect(
      pool.query(
        `INSERT INTO sessions (site_id, machine_id, operation_id, operator_id, opened_at) VALUES ($1, 'cutter-01', $2, 'petro', $3)`,
        [site, opened.body.session.operation_id, '2026-03-02T12:00:00Z'],
      ),
    ).rejects.toThrow(/sessions_no_overlap/);
  });

  it('close sets server time, records who closed it, and only ever once', async () => {
    const site = await shopSite(http);
    t.clock.set('2026-03-02T09:00:00Z');
    const opened = await scan(http, site, 'cutter-01', 'J-100', 10, 'ivan');
    const id = opened.body.session.session_id;
    t.clock.set('2026-03-02T09:47:12Z');
    const closed = await http.post(`/v1/sessions/${id}/close`, { closed_by: 'ivan' });
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({
      already_closed: false,
      session: {
        closed_at: '2026-03-02T09:47:12.000Z',
        closed_by: 'ivan',
        close_reason: 'operator',
      },
    });
    t.clock.set('2026-03-02T10:00:00Z');
    const again = await http.post(`/v1/sessions/${id}/close`, {
      closed_by: 'boss',
      close_reason: 'supervisor',
    });
    expect(again.body).toMatchObject({
      already_closed: true,
      session: { closed_at: '2026-03-02T09:47:12.000Z', closed_by: 'ivan' },
    });
    await expect(
      pool.query('UPDATE sessions SET closed_at = now() WHERE session_id = $1', [id]),
    ).rejects.toThrow(/closed once/);
    await expect(pool.query('DELETE FROM sessions WHERE session_id = $1', [id])).rejects.toThrow(
      /never deleted/,
    );
    // a closed machine can be scanned again
    expect((await scan(http, site, 'cutter-01', 'J-100', 10, 'ivan')).status).toBe(201);
  });

  it('unknown machine, operation, operator or session → 404; a time in the body → 400', async () => {
    const site = await shopSite(http);
    expect((await scan(http, site, 'press-09', 'J-100', 10, 'ivan')).status).toBe(404);
    expect((await scan(http, site, 'cutter-01', 'J-100', 40, 'ivan')).body.code).toBe(
      'OPERATION_NOT_FOUND',
    );
    expect((await scan(http, site, 'cutter-01', 'J-100', 10, 'olena')).body.code).toBe(
      'OPERATOR_NOT_FOUND',
    );
    expect(
      (
        await http.post('/v1/sessions/7d1f1d9e-0000-4000-8000-000000000000/close', {
          closed_by: 'x',
        })
      ).status,
    ).toBe(404);
    const withTime = await http.post('/v1/sessions', {
      site_id: site,
      machine_id: 'cutter-01',
      job_id: 'J-100',
      op_no: 10,
      operator_id: 'ivan',
      opened_at: '2026-03-02T08:00:00Z',
    });
    expect(withTime.status).toBe(400);
  });
});
