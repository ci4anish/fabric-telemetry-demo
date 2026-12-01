import type { SiteDto } from '@steelview/shared';
import type { ApiClient } from './api-client';

/** The simulated shop (PRD 9.1, UX drafts): four machines, one gateway each, four operators. */
export type MachineKind = 'cutter' | 'welder' | 'paint';
export type ScenarioName = 'normal_shift' | 'brief_fixture';

export interface ShopMachine {
  machine_id: string;
  name: string;
  kind: MachineKind;
  gateway_id: string;
}

export const SHOP_MACHINES: ShopMachine[] = [
  { machine_id: 'cutter-01', name: 'Plasma cutter', kind: 'cutter', gateway_id: 'gw-01' },
  { machine_id: 'cutter-02', name: 'Plasma cutter', kind: 'cutter', gateway_id: 'gw-02' },
  { machine_id: 'welder-01', name: 'Welding robot', kind: 'welder', gateway_id: 'gw-03' },
  { machine_id: 'paint-01', name: 'Paint booth', kind: 'paint', gateway_id: 'gw-04' },
];

export const SHOP_OPERATORS = [
  { operator_id: 'ivan', name: 'Ivan', badge_code: 'B-0001' },
  { operator_id: 'petro', name: 'Petro', badge_code: 'B-0002' },
  { operator_id: 'olena', name: 'Olena', badge_code: 'B-0003' },
  { operator_id: 'mykola', name: 'Mykola', badge_code: 'B-0004' },
];

/** Which machine kind performs an operation of the routing. */
export const OP_KIND: Record<number, MachineKind> = { 10: 'cutter', 20: 'welder', 30: 'paint' };

export const SCENARIOS: Record<ScenarioName, { title: string; description: string }> = {
  normal_shift: {
    title: 'Normal shift',
    description:
      'Orders keep arriving, operators scan them onto machines, machines run and report. Runs until you stop it. Disturb any machine while it runs.',
  },
  brief_fixture: {
    title: 'Brief fixture',
    description:
      'cutter-01 plays the take-home script, faster than real time: duplicates, out-of-order delivery, counter reset, outage, full replay. Expect 42 parts on J-100 · op 10. Ends by itself.',
  },
};

/**
 * A new site through the public API (PRD 10.3): the machines (plausibility check off, because
 * accelerated playback produces parts faster than any real machine, PRD 2.5) and the operators.
 */
export async function setupSite(api: ApiClient, scenario: ScenarioName): Promise<SiteDto> {
  const site = await api.createSite({ scenario });
  await api.registerMachines(
    site.site_id,
    SHOP_MACHINES.map((m) => ({
      machine_id: m.machine_id,
      name: m.name,
      max_parts_per_minute: null,
      heartbeat_interval_s: 10,
    })),
  );
  await api.registerOperators(site.site_id, SHOP_OPERATORS);
  return site;
}
