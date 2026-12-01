import Decimal from 'decimal.js';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { P7, stockCmd, stockSite } from '../test/fixtures';

const CUT = (site_id: string, overrides: Record<string, unknown> = {}) => ({
  site_id,
  input_lot: 'P-7',
  outputs: [
    { kind: 'part_batch', job: 'J-100', qty_pcs: 40, part_area_mm2: '45000' },
    { kind: 'part_batch', job: 'J-101', qty_pcs: 20, part_area_mm2: '50000' },
    { kind: 'remnant', length_mm: '1500', width_mm: '800' },
  ],
  scrap_mass_kg: '39.250',
  ...overrides,
});

/** Step 6.4: cutting P-7 for J-100 and J-101 (PRD 7.5). */
describe('cutting transformation (step 6.4)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const count = async (table: string, site: string) =>
    Number(
      (await pool.query(`SELECT count(*) FROM ${table} WHERE site_id = $1`, [site])).rows[0].count,
    );
  const sum = (xs: string[]) => xs.reduce((s, x) => s.plus(x), new Decimal(0)).toFixed(3);

  beforeAll(async () => {
    t = await createTestApp('2026-03-02T10:30:00Z');
    http = api(t);
  });
  afterAll(async () => {
    await t.close();
    await pool.end();
  });

  async function plateReservedForJ100() {
    const site = await stockSite(http);
    await stockCmd(http, 'receive', 'receive-P-7', P7(site));
    await stockCmd(http, 'reserve', 'reserve-P-7', { site_id: site, lot: 'P-7', job: 'J-100' });
    return site;
  }

  it('masses reconcile, mass and value deltas sum to 0, shares 199.84 / 111.02 / 113.04, lineage and heat', async () => {
    const site = await plateReservedForJ100();
    const res = await stockCmd(http, 'transform', 'cut-P-7', CUT(site));
    expect(res.status).toBe(201);
    const m = res.body.movements as {
      lot_id: string;
      d_on_hand_pcs: number;
      d_reserved_pcs: number;
      d_on_hand_kg: string;
      d_value: string;
    }[];
    expect(sum(m.map((x) => x.d_on_hand_kg))).toBe('0.000');
    expect(sum(m.map((x) => x.d_value))).toBe('0.000');
    expect([...m.map((x) => x.lot_id)]).toEqual([...m.map((x) => x.lot_id)].sort()); // sorted by lot_id

    const byKind = Object.fromEntries(
      (
        res.body.details.outputs as {
          kind: string;
          lot_id: string;
          mass_kg: string;
          value: string;
        }[]
      ).map((o) => [o.lot_id.replace(/-[0-9a-f]{8}$/, ''), [o.mass_kg, o.value]]),
    );
    expect(byKind).toEqual({
      'J-100-B': ['141.300', '199.84'],
      'J-101-B': ['78.500', '111.02'],
      'P-7-R': ['94.200', '113.04'],
    });
    expect(res.body.details).toMatchObject({
      input_kg: '353.250',
      scrap_kg: '39.250',
      difference_kg: '0.000',
    });
    expect(m.find((x) => x.lot_id === 'P-7')).toMatchObject({
      d_on_hand_pcs: -1,
      d_reserved_pcs: -1,
      d_on_hand_kg: '-353.250',
      d_value: '-423.90',
    });
    expect(m.find((x) => x.lot_id === 'SCRAP-S355')).toMatchObject({
      d_on_hand_pcs: 0,
      d_on_hand_kg: '39.250',
      d_value: '0.00',
    });

    // the new lots: parent P-7, P-7's heat, material and thickness; part batches belong to their job
    const lots = (await http.get(`/v1/stock/lots?site=${site}`)).body.lots as Record<
      string,
      unknown
    >[];
    const created = lots.filter((l) =>
      (res.body.created_lots as string[]).includes(l.lot_id as string),
    );
    expect(created).toHaveLength(3);
    for (const l of created) {
      expect(l).toMatchObject({
        parent_lot_id: 'P-7',
        heat_number: 'H-2026-0412',
        material_id: 'S355',
        thickness_mm: '10.0',
      });
    }
    expect(created.find((l) => l.kind === 'part_batch' && l.job_id === 'J-100')).toMatchObject({
      balance: { on_hand_pcs: 40, on_hand_kg: '141.300', value: '199.84' },
    });
    expect(created.find((l) => l.kind === 'remnant')).toMatchObject({
      length_mm: '1500.0',
      width_mm: '800.0',
      balance: { on_hand_pcs: 1 },
    });
    expect(lots.find((l) => l.lot_id === 'P-7')).toMatchObject({
      balance: { on_hand_pcs: 0, reserved_pcs: 0, on_hand_kg: '0.000', value: '0.00' },
      reserved_by_job: {},
    });
  });

  it('repeating with the same key changes nothing; a second cut with a new key is a 409', async () => {
    const site = await plateReservedForJ100();
    const first = await stockCmd(http, 'transform', 'cut-P-7', CUT(site));
    const movements = await count('stock_movements', site);
    const lotsCount = await count('lots', site);
    const again = await stockCmd(http, 'transform', 'cut-P-7', CUT(site));
    expect(again.status).toBe(201);
    expect(again.body).toEqual(first.body);
    expect(await count('stock_movements', site)).toBe(movements);
    expect(await count('lots', site)).toBe(lotsCount);
    const second = await stockCmd(http, 'transform', 'cut-P-7-again', CUT(site));
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('INPUT_CONSUMED');
  });

  it('two parallel cuts of one plate: one 201, one 409, never a 500 or a lot-id clash', async () => {
    const site = await plateReservedForJ100();
    const [a, b] = await Promise.all([
      stockCmd(http, 'transform', 'cut-a', CUT(site)),
      stockCmd(http, 'transform', 'cut-b', CUT(site)),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
  });

  it('scrap off by more than 1 % → 422 with the difference, nothing written', async () => {
    const site = await plateReservedForJ100();
    const movements = await count('stock_movements', site);
    const lotsCount = await count('lots', site);
    const commands = await count('stock_commands', site);
    const res = await stockCmd(
      http,
      'transform',
      'cut-bad',
      CUT(site, { scrap_mass_kg: '30.000' }),
    );
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      code: 'MASS_MISMATCH',
      difference_kg: '9.250',
      tolerance_kg: '3.533',
    });
    expect([
      await count('stock_movements', site),
      await count('lots', site),
      await count('stock_commands', site),
    ]).toEqual([movements, lotsCount, commands]);
    // within 1 %: accepted, the difference goes into the scrap
    const ok = await stockCmd(http, 'transform', 'cut-ok', CUT(site, { scrap_mass_kg: '37.000' }));
    expect(ok.status).toBe(201);
    expect(ok.body.details).toMatchObject({
      scrap_declared_kg: '37.000',
      difference_kg: '2.250',
      scrap_kg: '39.250',
    });
  });

  it('validation: held input 409; unknown job, two remnants, a remnant that does not fit, no part batch 422', async () => {
    const site = await stockSite(http);
    await stockCmd(
      http,
      'receive',
      'rcv',
      P7(site, { on_hold: true, hold_reason: 'no certificate' }),
    );
    expect((await stockCmd(http, 'transform', 'c1', CUT(site))).body).toMatchObject({
      statusCode: 409,
      code: 'INPUT_HELD',
    });
    const outputs = CUT(site).outputs;
    const bad = async (o: unknown[]) =>
      (await stockCmd(http, 'transform', `c-${Math.random()}`, CUT(site, { outputs: o }))).body;
    expect(
      await bad([{ kind: 'part_batch', job: 'J-999', qty_pcs: 1, part_area_mm2: '1' }]),
    ).toMatchObject({ statusCode: 422, code: 'UNKNOWN_JOB' });
    expect(await bad([...outputs, outputs[2]])).toMatchObject({
      statusCode: 422,
      code: 'ONE_REMNANT',
    });
    expect(
      await bad([outputs[0], { kind: 'remnant', length_mm: '3001', width_mm: '10' }]),
    ).toMatchObject({ code: 'REMNANT_DOES_NOT_FIT' });
    expect(await bad([outputs[2]])).toMatchObject({ code: 'NO_PART_BATCH' });
  });

  it('a remnant can be cut again; its value splits the same way', async () => {
    const site = await plateReservedForJ100();
    const cut = await stockCmd(http, 'transform', 'cut-P-7', CUT(site));
    const remnant = (cut.body.created_lots as string[]).find((id) => id.startsWith('P-7-R-'))!;
    // 1500 × 800 × 10 mm = 94.200 kg, 113.04 EUR: 20 parts of 45 000 mm² = 70.650 kg, no remnant
    const res = await stockCmd(http, 'transform', 'cut-R', {
      site_id: site,
      input_lot: remnant,
      outputs: [{ kind: 'part_batch', job: 'J-100', qty_pcs: 20, part_area_mm2: '45000' }],
      scrap_mass_kg: '23.550',
    });
    expect(res.status).toBe(201);
    expect(res.body.details.outputs).toMatchObject([{ mass_kg: '70.650', value: '113.04' }]);
    const lot = (await http.get(`/v1/stock/lots/${res.body.created_lots[0]}?site=${site}`)).body;
    expect(lot).toMatchObject({ parent_lot_id: remnant, heat_number: 'H-2026-0412' });
  });
});
