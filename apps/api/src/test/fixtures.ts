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

/** Ingest helper that fails loudly on a non-200. */
export async function ingest(http: Http, events: unknown[]) {
  const res = await http.post('/v1/ingest', { events });
  if (res.status !== 200) throw new Error(`ingest: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { results: { status: string }[]; counts: Record<string, number> };
}

const hhmm = (day: string, time: string) =>
  `${day}T${time.length === 5 ? `${time}:00` : time}.000Z`;

/**
 * Envelopes of the brief's cutter-01 fixture (PRD 10.4), each observation once, in delivery order:
 * heartbeats every 10 s 09:00–10:07:20, readings every 5 min from 09:05 (0…40), STOPPED at 09:31
 * delivered before the RUNNING observed at 09:30, RUNNING and reading 2 at 09:32; the 09:20 reading
 * is listed twice. One adapter run, sequence in observation order. (The full replay is played by the
 * simulator in the 5.2 fixture test.)
 */
export function briefEnvelopes(site_id: string, day = '2026-03-02'): EventEnvelope[] {
  type Item = { time: string; signal: 'heartbeat' | 'parts_count' | 'state'; value: unknown };
  const items: Item[] = [];
  const start = Date.parse(hhmm(day, '09:00'));
  for (let t = start; t <= Date.parse(hhmm(day, '10:07:20')); t += 10_000) {
    items.push({ time: new Date(t).toISOString().slice(11, 19), signal: 'heartbeat', value: null });
  }
  const readings: [string, number][] = [
    ['09:05', 0],
    ['09:10', 8],
    ['09:15', 16],
    ['09:20', 24],
    ['09:25', 32],
    ['09:30', 40],
    ['09:32', 2],
  ];
  for (const [time, v] of readings) items.push({ time, signal: 'parts_count', value: v });
  items.push({ time: '09:05', signal: 'state', value: 'RUNNING' });
  items.push({ time: '09:30', signal: 'state', value: 'RUNNING' });
  items.push({ time: '09:31', signal: 'state', value: 'STOPPED' });
  items.push({ time: '09:32', signal: 'state', value: 'RUNNING' });
  items.sort((a, b) => Date.parse(hhmm(day, a.time)) - Date.parse(hhmm(day, b.time)));
  const units = { heartbeat: 'none', parts_count: 'count', state: 'state' } as const;
  const envelopes = items.map((it, i) =>
    makeEvent(site_id, {
      signal: it.signal,
      value: it.value as never,
      unit: units[it.signal],
      observed_at: hhmm(day, it.time),
      source_sequence: i + 1,
    }),
  );
  const r20 = envelopes.find((e) => e.signal === 'parts_count' && e.value === 24)!;
  // delivery order: the 09:30 RUNNING goes out after the 09:31 STOPPED
  const late = envelopes.find((e) => e.signal === 'state' && e.observed_at === hhmm(day, '09:30'))!;
  const inOrder = envelopes.filter((e) => e !== late);
  inOrder.splice(
    inOrder.findIndex((e) => e.signal === 'state' && e.value === 'STOPPED') + 1,
    0,
    late,
  );
  return [...inOrder, r20];
}

/** J-100: 50 brackets; cutting 60 min, welding 240, painting 120 (PRD 8.1). */
export const J100 = (site_id: string) => ({
  site_id,
  job_id: 'J-100',
  description: '50 brackets',
  quantity_ordered_pcs: 50,
  due_at: '2026-03-06T16:00:00Z',
  operations: [
    { op_no: 10, name: 'Cutting', planned_qty_pcs: 50, planned_effort_min: 60 },
    { op_no: 20, name: 'Welding', planned_qty_pcs: 50, planned_effort_min: 240 },
    { op_no: 30, name: 'Painting', planned_qty_pcs: 50, planned_effort_min: 120 },
  ],
});

export const OPERATORS = [
  { operator_id: 'ivan', name: 'Ivan', badge_code: 'B-0001' },
  { operator_id: 'petro', name: 'Petro', badge_code: 'B-0002' },
];

/** Site with machines, operators and J-100 (and J-101 with one cutting op), ready for sessions. */
export async function shopSite(
  http: Http,
  machines: { machine_id: string; name: string; max_parts_per_minute: number | null }[] = MACHINES,
): Promise<string> {
  const site = await newSite(http, machines);
  const ops = await http.post(`/v1/sites/${site}/operators`, { operators: OPERATORS });
  if (ops.status !== 201) throw new Error(`operators: ${ops.status}`);
  for (const job of [
    J100(site),
    {
      site_id: site,
      job_id: 'J-101',
      description: '20 base plates',
      quantity_ordered_pcs: 20,
      operations: [{ op_no: 10, name: 'Cutting', planned_qty_pcs: 20, planned_effort_min: 30 }],
    },
  ]) {
    const res = await http.post('/v1/jobs', job);
    if (res.status !== 201) throw new Error(`job: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return site;
}

export const scan = (
  http: Http,
  site_id: string,
  machine_id: string,
  job_id: string,
  op_no: number,
  operator_id: string,
) => http.post('/v1/sessions', { site_id, machine_id, job_id, op_no, operator_id });

/** Stock helpers: a command with an Idempotency-Key, and a site with S355 and J-100/J-101. */
export const stockCmd = (http: Http, path: string, key: string, body: Record<string, unknown>) =>
  http.post(`/v1/stock/${path}`, body, { 'idempotency-key': key });

export const P7 = (site_id: string, overrides: Record<string, unknown> = {}) => ({
  site_id,
  lot_id: 'P-7',
  material_id: 'S355',
  heat_number: 'H-2026-0412',
  thickness_mm: '10',
  length_mm: '3000',
  width_mm: '1500',
  price_per_kg: '1.2000',
  currency: 'EUR',
  on_hold: false,
  hold_reason: null,
  ...overrides,
});

export async function stockSite(http: Http): Promise<string> {
  const site = await shopSite(http);
  const res = await http.post(`/v1/sites/${site}/materials`, {
    materials: [{ material_id: 'S355', grade: 'S355JR', density_kg_per_m3: '7850' }],
  });
  if (res.status !== 201) throw new Error(`materials: ${res.status} ${JSON.stringify(res.body)}`);
  return site;
}
