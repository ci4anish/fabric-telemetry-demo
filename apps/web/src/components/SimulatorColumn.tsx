import {
  DISTURBANCES,
  type MachineView,
  type Simulation,
  type SimulationState,
} from '@steelview/simulator';
import type { MachineState } from '@steelview/shared';
import { Fragment, useState } from 'react';
import { Button, cx } from './ui';

const RING: Record<MachineState, string> = {
  RUNNING: '#1D5FD1',
  IDLE: '#9CC4CF',
  STOPPED: '#C2410C',
  UNAVAILABLE: '#B8A3E0',
};

/** The simulated shop floor (PRD 9.1, left): run state, orders, machines on their table rows, disturbances. */
export function SimulatorColumn({
  sim,
  state,
  expanded,
}: {
  sim: Simulation;
  state: SimulationState;
  expanded: { machine: string; height: number } | null;
}) {
  const machines = [...state.machines].sort((a, b) => a.machine_id.localeCompare(b.machine_id));
  const [target, setTarget] = useState(
    machines.find((m) => !m.scripted)?.machine_id ?? machines[0]!.machine_id,
  );
  const running = state.status === 'running';
  return (
    <aside
      aria-label="Simulated shop floor"
      className="flex min-w-0 flex-[1_1_360px] flex-col rounded-xl border border-floor-line md:rounded-r-none md:border-r-0 bg-floor px-4 pb-4"
    >
      <div className="flex h-(--head-h) flex-col justify-center gap-2 overflow-hidden">
        <span className="text-xs font-semibold tracking-[.08em] text-floor-ink uppercase">
          Simulated shop floor
        </span>
        <div className="flex flex-col gap-1" aria-live="polite">
          {state.feed.slice(0, 2).map((f, i) => (
            <span
              key={f.at + f.text}
              className={cx('truncate font-mono text-[11px]', i === 0 ? 'text-ink' : 'text-muted')}
            >
              {f.text}
            </span>
          ))}
          {state.feed.length === 0 && (
            <span className="text-[11px] text-muted">Waiting for the first order…</span>
          )}
        </div>
      </div>

      <div className="flex flex-col">
        {machines.map((m) => (
          <Fragment key={m.machine_id}>
            <FloorMachine m={m} />
            {expanded?.machine === m.machine_id && (
              <div
                className="hidden md:block"
                style={{ height: expanded.height }}
                aria-hidden="true"
              />
            )}
          </Fragment>
        ))}
      </div>

      <div className="mt-2.5 flex flex-col gap-1.5 border-t border-floor-rule pt-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold">Disturb</span>
          <select
            aria-label="Machine to disturb"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className="min-h-9 rounded-lg border border-floor-btn bg-white px-2 font-mono text-xs"
          >
            {machines.map((m) => (
              <option key={m.machine_id} value={m.machine_id} disabled={m.scripted}>
                {m.machine_id}
                {m.scripted ? ' (scripted)' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {DISTURBANCES.map((d) => (
            <Button
              key={d.id}
              variant="floor"
              disabled={!running}
              onClick={() => sim.disturb(target, d.id)}
            >
              {d.label}
            </Button>
          ))}
        </div>
        <p className="m-0 font-mono text-[11px] text-muted">
          sent {state.batches_sent} batches · server answered: {state.totals.accepted} accepted,{' '}
          {state.totals.duplicate} duplicate, {state.totals.conflict} conflict,{' '}
          {state.totals.quarantined} quarantined, {state.totals.rejected} rejected
        </p>
        {state.errors.length > 0 && (
          <details className="text-[11px] text-reject-ink">
            <summary>{state.errors.length} simulator error(s)</summary>
            <ul className="m-0 pl-4">
              {state.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </aside>
  );
}

function FloorMachine({ m }: { m: MachineView }) {
  const ring = RING[m.state];
  const work = m.job_id
    ? `${m.job_id} · ${m.op_no} · ${m.operator_name}`
    : m.state === 'UNAVAILABLE'
      ? 'powered off'
      : 'no session';
  const counter = m.counter !== null ? `counter ${m.counter}` : 'no counter';
  return (
    <div className="flex h-(--row-h) items-center gap-2.5 border-t border-floor-rule">
      <span
        className="inline-flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-full border-[3px]"
        style={{ borderColor: ring }}
      >
        <span
          className="h-2.5 w-2.5 rounded-full"
          style={{ background: m.state === 'UNAVAILABLE' ? '#DDE1E6' : ring }}
        />
      </span>
      <div className="flex min-w-0 flex-auto flex-col">
        <span className="truncate font-mono text-xs font-semibold">
          {m.machine_id} · {m.state}
        </span>
        <span className="truncate text-[11px] text-muted">
          {counter} · {work}
        </span>
      </div>
      <div className="flex flex-col items-end gap-0.5">
        <span
          className={cx(
            'rounded-full px-1.5 py-px font-mono text-[10px] font-semibold whitespace-nowrap',
            m.link_up ? 'bg-live-bg text-live-ink' : 'bg-stale-bg text-stale-ink',
          )}
          title={m.adapter_instance_id}
        >
          {m.gateway_id} {m.link_up ? '●' : 'link cut'}
        </span>
        <span className="inline-flex gap-0.5" aria-label={`${m.buffered} events buffered`}>
          {Array.from({ length: Math.min(m.buffered, 12) }, (_, i) => (
            <span key={i} className="h-2.5 w-1.5 rounded-[2px] bg-stale-soft" />
          ))}
          {m.buffered > 12 && (
            <span className="font-mono text-[10px] text-stale-ink">+{m.buffered - 12}</span>
          )}
        </span>
      </div>
    </div>
  );
}
