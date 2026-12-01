import { randomUUID } from 'node:crypto';
import type { EventEnvelope } from '@steelview/shared';
import type { api } from './app';

type Http = ReturnType<typeof api>;

export const MACHINES = [
  { machine_id: 'cutter-01', name: 'Plasma cutter 1', max_parts_per_minute: null },
  { machine_id: 'cutter-02', name: 'Plasma cutter 2', max_parts_per_minute: null },
  { machine_id: 'welder-01', name: 'Welding cell', max_parts_per_minute: null },
  { machine_id: 'paint-01', name: 'Paint booth', max_parts_per_minute: null },
];

/** A fresh site with the four demo machines (PRD 10.4: one site per test). */
export async function newSite(
  http: Http,
  machines: { machine_id: string; name: string; max_parts_per_minute: number | null }[] = MACHINES,
): Promise<string> {
  const site = await http.post('/v1/sites', { scenario: 'test' });
  if (site.status !== 201) throw new Error(`site: ${site.status}`);
  const reg = await http.post(`/v1/sites/${site.body.site_id}/machines`, { machines });
  if (reg.status !== 201) throw new Error(`machines: ${reg.status} ${JSON.stringify(reg.body)}`);
  return site.body.site_id;
}

/** A valid event envelope; override anything. */
export function makeEvent(
  site_id: string,
  overrides: Partial<EventEnvelope> & Record<string, unknown> = {},
): EventEnvelope {
  return {
    event_id: randomUUID(),
    schema_version: 1,
    site_id,
    machine_id: 'cutter-01',
    adapter_instance_id: 'gw-01:boot-1',
    source_sequence: 1,
    observed_at: '2026-03-02T09:00:00.000Z',
    signal: 'parts_count',
    value: 0,
    unit: 'count',
    quality: 'good',
    mapping_version: 'map-1',
    ...overrides,
  } as EventEnvelope;
}

export const heartbeat = (
  site_id: string,
  observed_at: string,
  seq: number,
  machine_id = 'cutter-01',
) =>
  makeEvent(site_id, {
    machine_id,
    signal: 'heartbeat',
    value: null,
    unit: 'none',
    observed_at,
    source_sequence: seq,
  });
export const counter = (
  site_id: string,
  observed_at: string,
  value: number,
  seq: number,
  machine_id = 'cutter-01',
) =>
  makeEvent(site_id, {
    machine_id,
    signal: 'parts_count',
    value,
    unit: 'count',
    observed_at,
    source_sequence: seq,
  });
export const state = (
  site_id: string,
  observed_at: string,
  value: string,
  seq: number,
  machine_id = 'cutter-01',
) =>
  makeEvent(site_id, {
    machine_id,
    signal: 'state',
    value,
    unit: 'state',
    observed_at,
    source_sequence: seq,
  });
