import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { J100, newSite } from '../test/fixtures';

describe('jobs (step 4.1)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T08:50:00Z');
    http = api(t);
  });
  afterAll(() => t.close());

  it('creates J-100 with operations 10/20/30 and reads it back', async () => {
    const site = await newSite(http);
    const created = await http.post('/v1/jobs', J100(site));
    expect(created.status).toBe(201);
    const read = await http.get(`/v1/jobs/J-100?site=${site}`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({
      site_id: site,
      job_id: 'J-100',
      quantity_ordered_pcs: 50,
      created_at: '2026-03-02T08:50:00.000Z',
      due_at: '2026-03-06T16:00:00.000Z',
    });
    expect(
      read.body.operations.map((o: Record<string, unknown>) => [
        o.op_no,
        o.name,
        o.planned_qty_pcs,
        o.planned_effort_min,
      ]),
    ).toEqual([
      [10, 'Cutting', 50, 60],
      [20, 'Welding', 50, 240],
      [30, 'Painting', 50, 120],
    ]);
    expect(read.body.operations[0].operation_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(read.body).toEqual(created.body);
  });

  it('the same job id twice on one site is a 409; another site may reuse it; bad routing is a 400', async () => {
    const site = await newSite(http);
    const other = await newSite(http);
    expect((await http.post('/v1/jobs', J100(site))).status).toBe(201);
    expect((await http.post('/v1/jobs', J100(site))).body).toMatchObject({
      statusCode: 409,
      code: 'JOB_EXISTS',
    });
    expect((await http.post('/v1/jobs', J100(other))).status).toBe(201);
    const dupOps = {
      ...J100(site),
      job_id: 'J-101',
      operations: [J100(site).operations[0], J100(site).operations[0]],
    };
    expect((await http.post('/v1/jobs', dupOps)).status).toBe(400);
    expect((await http.get(`/v1/jobs/J-999?site=${site}`)).status).toBe(404);
  });
});
