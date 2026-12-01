import {
  measureServerOffset,
  offsetSimClock,
  setupSite,
  Simulation,
  type ScenarioName,
  type SimulationState,
} from '@steelview/simulator';
import { useSyncExternalStore } from 'react';
import { api } from './api';

/**
 * The simulation lives in the tab that started it (PRD 10.3): module state, gone on reload. The
 * server keeps the site; a tab without the simulation shows the site's server state.
 */
let current: Simulation | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export async function startSimulation(scenario: ScenarioName): Promise<string> {
  current?.stop();
  const site = await setupSite(api, scenario);
  // observations are stamped on the server's clock, like a gateway synced by NTP
  const offset = await measureServerOffset(api);
  const sim = new Simulation({
    api,
    clock: offsetSimClock(offset),
    siteId: site.site_id,
    scenario,
    speed: 60,
  });
  current = sim;
  sim.run();
  notify();
  return site.site_id;
}

export function currentSimulation(): Simulation | null {
  return current;
}

const subscribeCurrent = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The simulation running in this tab for `siteId`, if any, and its state (re-rendered on every tick). */
export function useSimulation(siteId: string | null): {
  sim: Simulation | null;
  state: SimulationState | null;
} {
  const sim = useSyncExternalStore(subscribeCurrent, () => current);
  const mine = sim && sim.siteId === siteId ? sim : null;
  const state = useSyncExternalStore(
    (l) => (mine ? mine.subscribe(l) : () => undefined),
    () => (mine ? mine.getState() : null),
  );
  return { sim: mine, state };
}
