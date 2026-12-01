/** Telemetry signals known to the product (PRD 1.6). Any other signal is quarantined on ingest. */
export const SIGNALS = ['state', 'parts_count', 'heartbeat'] as const;
export type Signal = (typeof SIGNALS)[number];
