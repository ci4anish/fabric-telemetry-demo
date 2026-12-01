import { describe, expect, it } from 'vitest';
import { SIGNALS, signalValueSchema } from './signals';

describe('signal value shapes (PRD 1.6)', () => {
  const ok = (v: unknown) => signalValueSchema.safeParse(v).success;

  it('knows exactly state, parts_count and heartbeat', () => {
    expect([...SIGNALS]).toEqual(['state', 'parts_count', 'heartbeat']);
  });

  it('accepts the documented shapes', () => {
    expect(ok({ signal: 'state', unit: 'state', value: 'RUNNING' })).toBe(true);
    expect(ok({ signal: 'parts_count', unit: 'count', value: 0 })).toBe(true);
    expect(ok({ signal: 'heartbeat', unit: 'none', value: null })).toBe(true);
  });

  it('rejects wrong values and units', () => {
    expect(ok({ signal: 'state', unit: 'state', value: 'DANCING' })).toBe(false);
    expect(ok({ signal: 'parts_count', unit: 'count', value: 'abc' })).toBe(false);
    expect(ok({ signal: 'parts_count', unit: 'count', value: -3 })).toBe(false);
    expect(ok({ signal: 'parts_count', unit: 'count', value: 2.5 })).toBe(false);
    expect(ok({ signal: 'parts_count', unit: 'pcs', value: 3 })).toBe(false);
    expect(ok({ signal: 'heartbeat', unit: 'none', value: 1 })).toBe(false);
  });
});
