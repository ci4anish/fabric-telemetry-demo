import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { largestRemainder, planCut, type CutOutput } from './transform';

const P7 = {
  thickness_mm: '10.0',
  length_mm: '3000.0',
  width_mm: '1500.0',
  density_kg_per_m3: '7850.000',
  on_hand_kg: '353.250',
  value: '423.90',
};
const OUTPUTS: CutOutput[] = [
  { kind: 'part_batch', lot_id: 'J-100-B', job: 'J-100', qty_pcs: 40, part_area_mm2: '45000' },
  { kind: 'part_batch', lot_id: 'J-101-B', job: 'J-101', qty_pcs: 20, part_area_mm2: '50000' },
  { kind: 'remnant', lot_id: 'P-7-R', length_mm: '1500', width_mm: '800' },
];

describe('planCut (step 6.4, PRD 7)', () => {
  it('PRD 7.3/7.4: masses from geometry, shares 199.84 / 111.02 / 113.04, sums exact', () => {
    const plan = planCut(P7, OUTPUTS, '39.250');
    expect(plan.outputs.map((o) => [o.lot_id, o.mass_kg, o.value])).toEqual([
      ['J-100-B', '141.300', '199.84'],
      ['J-101-B', '78.500', '111.02'],
      ['P-7-R', '94.200', '113.04'],
    ]);
    expect(plan).toMatchObject({ scrap_kg: '39.250', difference_kg: '0.000' });
    const values = plan.outputs.reduce((s, o) => s.plus(o.value), new Decimal(0));
    expect(values.toFixed(2)).toBe('423.90');
  });

  it('a difference within 1 % goes into the scrap; more than 1 % is refused', () => {
    expect(planCut(P7, OUTPUTS, '37.000')).toMatchObject({
      scrap_kg: '39.250',
      difference_kg: '2.250',
    });
    expect(() => planCut(P7, OUTPUTS, '35.000')).toThrow(/more than 1 %/);
    expect(() => planCut(P7, OUTPUTS, '43.000')).toThrow(/more than 1 %/);
  });

  it('largest remainder: rounding each share alone would create a cent; this never does', () => {
    const exact = new Map([
      ['a', new Decimal('0.335')],
      ['b', new Decimal('0.335')],
      ['c', new Decimal('0.33')],
    ]);
    expect(Object.fromEntries(largestRemainder('1.00', exact))).toEqual({
      a: '0.34',
      b: '0.33',
      c: '0.33',
    });
    const third = new Decimal(100).div(3);
    expect(
      Object.fromEntries(
        largestRemainder(
          '100.00',
          new Map([
            ['x', third],
            ['y', third],
            ['z', third],
          ]),
        ),
      ),
    ).toEqual({
      x: '33.34',
      y: '33.33',
      z: '33.33',
    });
  });
});
