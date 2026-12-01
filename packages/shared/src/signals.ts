import { z } from 'zod';

/**
 * Telemetry signals known to the product (PRD 1.6): a zod enum in code, not a table, because the
 * set changes only together with the code that interprets it. Any other signal is quarantined.
 */
export const signalSchema = z.enum(['state', 'parts_count', 'heartbeat']);
export type Signal = z.infer<typeof signalSchema>;
export const SIGNALS: readonly Signal[] = signalSchema.options;

/** Machine states reported by the gateway. UNAVAILABLE = gateway alive, controller silent (PRD 2.2). */
export const machineStateSchema = z.enum(['RUNNING', 'STOPPED', 'IDLE', 'UNAVAILABLE']);
export type MachineState = z.infer<typeof machineStateSchema>;

export const qualitySchema = z.enum(['good', 'uncertain', 'bad']);
export type Quality = z.infer<typeof qualitySchema>;

/**
 * Per-signal value shape and unit, checked on ingest after the envelope (PRD 1.6):
 * state → one of the machine states; parts_count → integer ≥ 0 counted in `count`; heartbeat → null.
 */
export const SIGNAL_SPECS = {
  state: { unit: 'state', value: machineStateSchema },
  parts_count: {
    unit: 'count',
    value: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  },
  heartbeat: { unit: 'none', value: z.null() },
} as const satisfies Record<Signal, { unit: string; value: z.ZodType }>;

/** Discriminated union on `signal` used for the second validation pass of an event. */
export const signalValueSchema = z.discriminatedUnion('signal', [
  z.object({
    signal: z.literal('state'),
    unit: z.literal(SIGNAL_SPECS.state.unit),
    value: SIGNAL_SPECS.state.value,
  }),
  z.object({
    signal: z.literal('parts_count'),
    unit: z.literal(SIGNAL_SPECS.parts_count.unit),
    value: SIGNAL_SPECS.parts_count.value,
  }),
  z.object({
    signal: z.literal('heartbeat'),
    unit: z.literal(SIGNAL_SPECS.heartbeat.unit),
    value: SIGNAL_SPECS.heartbeat.value,
  }),
]);
export type SignalValue = z.infer<typeof signalValueSchema>;
