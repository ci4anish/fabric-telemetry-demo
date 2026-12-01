import type { Clock } from '@steelview/shared';

/** Injection token for the product clock (system clock in production, a FakeClock in tests). */
export const CLOCK = Symbol('CLOCK');
export type { Clock };
