import type { Clock } from '@steelview/shared';

/** The simulator's clock: tells time and waits. Every timestamp it produces comes from `now()`. */
export interface SimClock extends Clock {
  sleepUntil(at: Date): Promise<void>;
}

/** Real time (the demo): waiting is a timer. */
export const realSimClock = (
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): SimClock => ({
  now: () => new Date(),
  sleepUntil: (at) => sleep(Math.max(0, at.getTime() - Date.now())),
});

/**
 * Fixture tests (PRD 10.4): waiting moves the clock to the target instantly. Pass the same clock
 * object to the api under test, and server time moves with it, step by step, with no speed-up.
 */
export function fakeSimClock(clock: Clock & { set(at: Date): void }): SimClock {
  return {
    now: () => clock.now(),
    sleepUntil: async (at) => {
      if (at.getTime() > clock.now().getTime()) clock.set(at);
    },
  };
}

/** Real time shifted by a measured offset to the server clock (the gateway's NTP, in the demo). */
export const offsetSimClock = (offsetMs: number): SimClock => ({
  now: () => new Date(Date.now() + offsetMs),
  sleepUntil: (at) =>
    new Promise((r) => setTimeout(r, Math.max(0, at.getTime() - Date.now() - offsetMs))),
});
