import { describe, expect, it } from 'vitest';
import { SIMULATED_SIGNALS } from './index';

describe('simulator package', () => {
  it('speaks the shared signal vocabulary', () => {
    expect(SIMULATED_SIGNALS).toContain('parts_count');
  });
});
