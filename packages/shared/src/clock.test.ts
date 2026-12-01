import { describe, expect, it } from 'vitest';
import { FakeClock } from './clock';

describe('FakeClock', () => {
  it('moves only when told to', () => {
    const clock = new FakeClock('2026-03-02T09:00:00Z');
    expect(clock.now().toISOString()).toBe('2026-03-02T09:00:00.000Z');
    clock.advance(30_000);
    expect(clock.now().toISOString()).toBe('2026-03-02T09:00:30.000Z');
    clock.set('2026-03-02T10:07:20Z');
    expect(clock.now().toISOString()).toBe('2026-03-02T10:07:20.000Z');
  });
});
