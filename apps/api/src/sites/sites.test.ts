import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';

const FOUR_MACHINES = [
  { machine_id: 'cutter-01', name: 'Plasma cutter 1', max_parts_per_minute: 10 },
  { machine_id: 'cutter-02', name: 'Plasma cutter 2', max_parts_per_minute: null },
  {
    machine_id: 'welder-01',
    name: 'Welding cell',
    max_parts_per_minute: null,
    heartbeat_interval_s: 10,
  },
  { machine_id: 'paint-01', name: 'Paint booth', max_parts_per_minute: null },
];

describe('registry (step 1.1)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T08:00:00Z');
    http = api(t);
  });
  afterAll(() => t.close());

  it('creates a site with four machines and reads them back', async () => {
    const site = await http.post('/v1/sites', { scenario: 'brief_fixture' });
    expect(site.status).toBe(201);
    expect(site.body).toMatchObject({
      scenario: 'brief_fixture',
      created_at: '2026-03-02T08:00:00.000Z',
    });
    const siteId: string = site.body.site_id;
    expect(siteId).toMatch(/^run-[0-9a-f]{16}$/);

    const reg = await http.post(`/v1/sites/${siteId}/machines`, { machines: FOUR_MACHINES });
    expect(reg.status).toBe(201);
    expect(reg.body.machines).toHaveLength(4);

    const read = await http.get(`/v1/sites/${siteId}/machines`);
    expect(read.status).toBe(200);
    expect(read.body.machines.map((m: { machine_id: string }) => m.machine_id)).toEqual([
      'cutter-01',
      'cutter-02',
      'paint-01',
      'welder-01',
    ]);
    const cutter = read.body.machines.find(
      (m: { machine_id: string }) => m.machine_id === 'cutter-01',
    );
    expect(cutter).toMatchObject({
      site_id: siteId,
      max_parts_per_minute: 10,
      heartbeat_interval_s: 10,
    });

    const whole = await http.get(`/v1/sites/${siteId}`);
    expect(whole.body).toMatchObject({ site_id: siteId, scenario: 'brief_fixture' });
    expect(whole.body.machines).toHaveLength(4);
  });

  it('a second site can register the same machine ids', async () => {
    const a = (await http.post('/v1/sites', { scenario: 'normal_shift' })).body.site_id;
    const b = (await http.post('/v1/sites', { scenario: 'normal_shift' })).body.site_id;
    expect(a).not.toBe(b);
    expect((await http.post(`/v1/sites/${a}/machines`, { machines: FOUR_MACHINES })).status).toBe(
      201,
    );
    expect((await http.post(`/v1/sites/${b}/machines`, { machines: FOUR_MACHINES })).status).toBe(
      201,
    );
    expect((await http.get(`/v1/sites/${b}/machines`)).body.machines).toHaveLength(4);
  });

  it('refuses the same machine id twice on one site, unknown sites and bad bodies', async () => {
    const s = (await http.post('/v1/sites', { scenario: 'normal_shift' })).body.site_id;
    await http.post(`/v1/sites/${s}/machines`, { machines: FOUR_MACHINES.slice(0, 1) });
    const again = await http.post(`/v1/sites/${s}/machines`, {
      machines: FOUR_MACHINES.slice(0, 2),
    });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'MACHINE_EXISTS', machine_ids: ['cutter-01'] });
    // nothing of the refused request was inserted
    expect((await http.get(`/v1/sites/${s}/machines`)).body.machines).toHaveLength(1);

    expect((await http.get('/v1/sites/run-nope0000/machines')).status).toBe(404);
    const bad = await http.post(`/v1/sites/${s}/machines`, {
      machines: [{ machine_id: 'x', name: 'x', max_parts_per_minute: '10' }],
    });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('VALIDATION_FAILED');
  });
});
