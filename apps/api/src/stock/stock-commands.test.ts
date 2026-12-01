import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { P7, stockCmd, stockSite } from '../test/fixtures';

describe('stock commands (step 6.2)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const movements = async (site: string) =>
    Number(
      (await pool.query('SELECT count(*) FROM stock_movements WHERE site_id = $1', [site])).rows[0]
        .count,
    );
  const lot = async (site: string, id: string) =>
    (await http.get(`/v1/stock/lots/${id}?site=${site}`)).body;

  beforeAll(async () => {
    t = await createTestApp('2026-03-02T07:00:00Z');
    http = api(t);
  });
  afterAll(async () => {
    await t.close();
    await pool.end();
  });

  it('receive (PRD 5.7): mass from dimensions × density, value = mass × price, a new plate lot', async () => {
    const site = await stockSite(http);
    const res = await stockCmd(http, 'receive', 'rcv-P-7', P7(site));
    expect(res.status).toBe(201);
    expect(res.body.movements).toMatchObject([
      {
        type: 'receive',
        lot_id: 'P-7',
        d_on_hand_pcs: 1,
        d_held_pcs: 0,
        d_on_hand_kg: '353.250',
        d_value: '423.90',
        currency: 'EUR',
      },
    ]);
    expect(await lot(site, 'P-7')).toMatchObject({
      kind: 'plate',
      parent_lot_id: null,
      heat_number: 'H-2026-0412',
      thickness_mm: '10.0',
      balance: {
        on_hand_pcs: 1,
        reserved_pcs: 0,
        held_pcs: 0,
        available_pcs: 1,
        on_hand_kg: '353.250',
        value: '423.90',
      },
    });
    expect((await stockCmd(http, 'receive', 'rcv-P-7-again', P7(site))).body.code).toBe(
      'LOT_EXISTS',
    );
    expect(
      (await stockCmd(http, 'receive', 'rcv-x', P7(site, { lot_id: 'P-8', material_id: 'S235' })))
        .body.code,
    ).toBe('UNKNOWN_MATERIAL');
  });

  it('receive on hold: on hand but not available until release_hold', async () => {
    const site = await stockSite(http);
    expect((await stockCmd(http, 'receive', 'r', P7(site, { on_hold: true }))).status).toBe(400); // needs a reason
    await stockCmd(
      http,
      'receive',
      'r',
      P7(site, { on_hold: true, hold_reason: 'no mill certificate' }),
    );
    expect((await lot(site, 'P-7')).balance).toMatchObject({
      on_hand_pcs: 1,
      held_pcs: 1,
      available_pcs: 0,
    });
    expect(
      (await stockCmd(http, 'reserve', 'res', { site_id: site, lot: 'P-7', job: 'J-100' })).body
        .code,
    ).toBe('INSUFFICIENT_STOCK');
    await stockCmd(http, 'release_hold', 'rh', {
      site_id: site,
      lot: 'P-7',
      reason: 'certificate arrived',
    });
    expect((await lot(site, 'P-7')).balance).toMatchObject({ held_pcs: 0, available_pcs: 1 });
    expect(
      (await stockCmd(http, 'release_hold', 'rh2', { site_id: site, lot: 'P-7', reason: 'again' }))
        .body.code,
    ).toBe('INSUFFICIENT_STOCK');
  });

  it('same key → the stored result, nothing applied twice; same key + different request → 422', async () => {
    const site = await stockSite(http);
    const first = await stockCmd(http, 'receive', 'k-1', P7(site));
    const n = await movements(site);
    const again = await t.app.inject({
      method: 'POST',
      url: '/v1/stock/receive',
      payload: P7(site),
      headers: { 'idempotency-key': 'k-1' },
    });
    expect(again.statusCode).toBe(201);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.json()).toEqual(first.body);
    expect(await movements(site)).toBe(n);
    const different = await stockCmd(http, 'receive', 'k-1', P7(site, { width_mm: '1250' }));
    expect(different.status).toBe(422);
    expect(different.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(
      (await stockCmd(http, 'reserve', 'k-1', { site_id: site, lot: 'P-7', job: 'J-100' })).status,
    ).toBe(422);
    expect(
      (await http.post('/v1/stock/reserve', { site_id: site, lot: 'P-7', job: 'J-100' })).body.code,
    ).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('concurrent retries with one key (first still open): one command, every caller gets the stored result, never a 500', async () => {
    const site = await stockSite(http);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => stockCmd(http, 'receive', 'same-key', P7(site))),
    );
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201, 201]);
    expect(new Set(results.map((r) => r.body.command_id)).size).toBe(1);
    expect(await movements(site)).toBe(1);
  });

  it('a refused command can be retried with its key: nothing was stored', async () => {
    const site = await stockSite(http);
    const early = await stockCmd(http, 'reserve', 'res-1', {
      site_id: site,
      lot: 'P-7',
      job: 'J-100',
    });
    expect(early.status).toBe(404);
    await stockCmd(http, 'receive', 'rcv', P7(site));
    expect(
      (await stockCmd(http, 'reserve', 'res-1', { site_id: site, lot: 'P-7', job: 'J-100' }))
        .status,
    ).toBe(201);
  });

  it('reserve, issue, release, consume, scrap and hold keep the buckets right', async () => {
    const site = await stockSite(http);
    await stockCmd(http, 'receive', 'rcv', P7(site));
    expect(
      (await stockCmd(http, 'reserve', 'res', { site_id: site, lot: 'P-7', job: 'J-100' })).status,
    ).toBe(201);
    expect((await lot(site, 'P-7')).balance).toMatchObject({
      on_hand_pcs: 1,
      reserved_pcs: 1,
      available_pcs: 0,
    });
    expect((await lot(site, 'P-7')).reserved_by_job).toEqual({ 'J-100': 1 });
    // issue of a lot already reserved for the job: recorded, no deltas
    const issued = await stockCmd(http, 'issue', 'iss', {
      site_id: site,
      lot: 'P-7',
      job: 'J-100',
    });
    expect(issued.body.movements).toMatchObject([
      { type: 'issue', d_on_hand_pcs: 0, d_reserved_pcs: 0 },
    ]);
    // for another job: nothing available
    expect(
      (await stockCmd(http, 'issue', 'iss2', { site_id: site, lot: 'P-7', job: 'J-101' })).body
        .code,
    ).toBe('INSUFFICIENT_STOCK');
    expect(
      (await stockCmd(http, 'release', 'rel-x', { site_id: site, lot: 'P-7', job: 'J-101' })).body
        .code,
    ).toBe('NOT_RESERVED_FOR_JOB');
    await stockCmd(http, 'release', 'rel', { site_id: site, lot: 'P-7', job: 'J-100' });
    // issue for J-101 now reserves it
    expect(
      (await stockCmd(http, 'issue', 'iss3', { site_id: site, lot: 'P-7', job: 'J-101' })).body
        .movements[0],
    ).toMatchObject({
      d_reserved_pcs: 1,
    });
    // consume: the whole plate goes to the job, its reservation released
    const consumed = await stockCmd(http, 'consume', 'con', {
      site_id: site,
      lot: 'P-7',
      job: 'J-101',
      qty_pcs: 1,
    });
    expect(consumed.body.movements[0]).toMatchObject({
      d_on_hand_pcs: -1,
      d_reserved_pcs: -1,
      d_on_hand_kg: '-353.250',
      d_value: '-423.90',
    });
    expect((await lot(site, 'P-7')).balance).toEqual({
      on_hand_pcs: 0,
      reserved_pcs: 0,
      held_pcs: 0,
      available_pcs: 0,
      on_hand_kg: '0.000',
      value: '0.00',
    });
    expect(
      (
        await stockCmd(http, 'consume', 'con2', {
          site_id: site,
          lot: 'P-7',
          job: 'J-101',
          qty_pcs: 1,
        })
      ).body.code,
    ).toBe('INSUFFICIENT_STOCK');

    // scrap: mass to the S355 bin with value 0
    await stockCmd(http, 'receive', 'rcv8', P7(site, { lot_id: 'P-8' }));
    expect(
      (await stockCmd(http, 'hold', 'h8', { site_id: site, lot: 'P-8', reason: 'dent' })).status,
    ).toBe(201);
    const scrapped = await stockCmd(http, 'scrap', 's8', {
      site_id: site,
      lot: 'P-8',
      reason: 'damaged in transport',
    });
    expect(scrapped.status).toBe(409); // held: release the hold first
    await stockCmd(http, 'release_hold', 'rh8', {
      site_id: site,
      lot: 'P-8',
      reason: 'inspected: scrap it',
    });
    const ok = await stockCmd(http, 'scrap', 's8b', {
      site_id: site,
      lot: 'P-8',
      reason: 'damaged in transport',
    });
    expect(ok.body.movements).toMatchObject([
      {
        type: 'scrap',
        lot_id: 'P-8',
        d_on_hand_pcs: -1,
        d_on_hand_kg: '-353.250',
        d_value: '-423.90',
      },
      {
        type: 'scrap',
        lot_id: 'SCRAP-S355',
        d_on_hand_pcs: 0,
        d_on_hand_kg: '353.250',
        d_value: '0.00',
      },
    ]);
    expect(await lot(site, 'SCRAP-S355')).toMatchObject({
      kind: 'scrap',
      balance: { on_hand_pcs: 0, on_hand_kg: '353.250' },
    });
    expect(
      (await stockCmd(http, 'reserve', 'rj', { site_id: site, lot: 'P-8', job: 'J-999' })).body
        .code,
    ).toBe('UNKNOWN_JOB');
  });

  describe('reversal rules (PRD 5.6)', () => {
    it('a wrong receipt is reversed by negated movements pointing at it; the right one is received anew', async () => {
      const site = await stockSite(http);
      const wrong = await stockCmd(http, 'receive', 'rcv-9', P7(site, { lot_id: 'P-9' }));
      const rev = await stockCmd(http, 'reverse', 'rev-9', {
        site_id: site,
        command_id: wrong.body.command_id,
        reason: 'plate is 8 mm',
      });
      expect(rev.status).toBe(201);
      expect(rev.body.movements).toMatchObject([
        {
          type: 'receive',
          lot_id: 'P-9',
          d_on_hand_pcs: -1,
          d_on_hand_kg: '-353.250',
          d_value: '-423.90',
          reverses_movement_id: wrong.body.movements[0].movement_id,
        },
      ]);
      // P-9 stays with a zero balance; the right plate is received as a new lot
      expect((await lot(site, 'P-9')).balance).toMatchObject({
        on_hand_pcs: 0,
        on_hand_kg: '0.000',
      });
      const right = await stockCmd(
        http,
        'receive',
        'rcv-9b',
        P7(site, { lot_id: 'P-9b', thickness_mm: '8' }),
      );
      expect(right.body.movements[0]).toMatchObject({ d_on_hand_kg: '282.600' });
    });

    it('at most once; a reversal is never reversed; a reversal that breaks an invariant is a 409', async () => {
      const site = await stockSite(http);
      const rcv = await stockCmd(http, 'receive', 'rcv', P7(site));
      const res = await stockCmd(http, 'reserve', 'res', {
        site_id: site,
        lot: 'P-7',
        job: 'J-100',
      });
      // the plate is reserved: reversing its receipt would leave reserved 1 > on hand 0
      const blocked = await stockCmd(http, 'reverse', 'rev-rcv', {
        site_id: site,
        command_id: rcv.body.command_id,
        reason: 'oops',
      });
      expect(blocked.status).toBe(409);
      expect(blocked.body).toMatchObject({
        code: 'INSUFFICIENT_STOCK',
        violations: [{ lot_id: 'P-7', rule: 'reserved_pcs + held_pcs <= on_hand_pcs' }],
      });
      // release first (reverse the reservation), then the receipt can be reversed
      const revRes = await stockCmd(http, 'reverse', 'rev-res', {
        site_id: site,
        command_id: res.body.command_id,
        reason: 'wrong job',
      });
      expect(revRes.status).toBe(201);
      expect(
        (
          await stockCmd(http, 'reverse', 'rev-res-2', {
            site_id: site,
            command_id: res.body.command_id,
            reason: 'again',
          })
        ).body.code,
      ).toBe('ALREADY_REVERSED');
      expect(
        (
          await stockCmd(http, 'reverse', 'rev-rev', {
            site_id: site,
            command_id: revRes.body.command_id,
            reason: 'x',
          })
        ).body.code,
      ).toBe('CANNOT_REVERSE_A_REVERSAL');
      expect(
        (
          await stockCmd(http, 'reverse', 'rev-rcv-2', {
            site_id: site,
            command_id: rcv.body.command_id,
            reason: 'oops',
          })
        ).status,
      ).toBe(201);
      expect((await lot(site, 'P-7')).balance).toMatchObject({ on_hand_pcs: 0, reserved_pcs: 0 });
    });

    it('two parallel reversals of one command: one wins, the other is a 409', async () => {
      const site = await stockSite(http);
      const rcv = await stockCmd(http, 'receive', 'rcv', P7(site));
      const [a, b] = await Promise.all([
        stockCmd(http, 'reverse', 'rev-a', {
          site_id: site,
          command_id: rcv.body.command_id,
          reason: 'a',
        }),
        stockCmd(http, 'reverse', 'rev-b', {
          site_id: site,
          command_id: rcv.body.command_id,
          reason: 'b',
        }),
      ]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
    });
  });
});
