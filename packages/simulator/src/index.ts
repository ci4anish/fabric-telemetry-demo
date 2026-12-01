import type { Signal } from '@steelview/shared';

/** Placeholder until phase 5: the simulator core has no DOM or Node APIs (lib ES2022 only, no types). */
export const SIMULATED_SIGNALS: readonly Signal[] = ['state', 'parts_count', 'heartbeat'];
