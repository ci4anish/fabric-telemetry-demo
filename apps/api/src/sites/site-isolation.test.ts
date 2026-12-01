import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';

/**
 * Step 1.2: two sites created in parallel with the same business ids stay fully separate.
 * The test grows with each phase (events in 2, sessions in 4, stock in 6).
 */
describe('site isolation (step 1.2)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  let a: string;
  let b: string;
  const MACHINES = [
    { machine_id: 'cutter-01', name: 'Cutter A', max_parts_per_minute: null },
    { machine_id: 'welder-01', name: 'Welder A', max_parts_per_minute: null },
  ];

  beforeAll(async () => {
    t = await createTestApp('2026-03-02T09:00:00Z');
    http = api(t);
    const [sa, sb] = await Promise.all([
      http.post('/v1/sites', { scenario: 'brief_fixture' }),
      http.post('/v1/sites', { scenario: 'normal_shift' }),
    ]);
    a = sa.body.site_id;
    b = sb.body.site_id;
    await Promise.all([
      http.post(`/v1/sites/${a}/machines`, { machines: MACHINES }),
      http.post(`/v1/sites/${b}/machines`, {
        machines: [{ ...MACHINES[0], name: 'Cutter B', max_parts_per_minute: 10 }],
      }),
    ]);
  });
  afterAll(() => t.close());

  it('keeps each site’s scenario, created_at and machines apart', async () => {
    const [ra, rb] = await Promise.all([http.get(`/v1/sites/${a}`), http.get(`/v1/sites/${b}`)]);
    expect(ra.body).toMatchObject({
      scenario: 'brief_fixture',
      created_at: '2026-03-02T09:00:00.000Z',
    });
    expect(rb.body).toMatchObject({ scenario: 'normal_shift' });
    expect(ra.body.machines.map((m: { name: string }) => m.name)).toEqual(['Cutter A', 'Welder A']);
    expect(rb.body.machines).toMatchObject([
      { machine_id: 'cutter-01', name: 'Cutter B', max_parts_per_minute: 10 },
    ]);
  });
});
