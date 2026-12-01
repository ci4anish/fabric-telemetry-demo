import type { MachineState } from '@steelview/shared';
import {
  DISTURBANCES,
  type JobView,
  type MachineView,
  type Simulation,
  type SimulationState,
} from '@steelview/simulator';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Fragment, useRef, useState } from 'react';
import { useSprings } from '../motion';
import { Button, cx } from './ui';

const RING: Record<MachineState, string> = {
  RUNNING: '#1D5FD1',
  IDLE: '#9CC4CF',
  STOPPED: '#C2410C',
  UNAVAILABLE: '#B8A3E0',
};

/** The simulated shop floor (PRD 9.1, left): orders, machines on their table rows, disturbances. */
export function SimulatorColumn({
  sim,
  state,
  expanded,
}: {
  sim: Pick<Simulation, 'disturb'>;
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
      className="flex min-w-0 flex-[1_1_360px] flex-col rounded-xl border border-floor-line bg-floor px-4 pb-4 md:rounded-r-none md:border-r-0"
    >
      <div className="flex h-(--head-h) flex-col justify-center gap-1.5 overflow-hidden">
        <span className="text-xs font-semibold tracking-[.08em] text-floor-ink uppercase">
          Simulated shop floor
        </span>
        <OrdersLane jobs={state.jobs} />
        <LatestEvent feed={state.feed} />
      </div>

      <div className="flex flex-col">
        {machines.map((m) => (
          <Fragment key={m.machine_id}>
            <FloorMachine m={m} active={running} />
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

const TOKEN =
  'inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold whitespace-nowrap';
const tokenId = (job: string, op: number) => `op-${job}-${op}`;

/**
 * New orders arrive as cards and split into their operation tokens; a token waiting in the lane
 * shares its layoutId with the one an operator carries to a machine, so it travels there.
 */
function OrdersLane({ jobs }: { jobs: JobView[] }) {
  const springs = useSprings();
  return (
    <div className="flex h-7 items-center gap-2 overflow-hidden" aria-label="Orders on the floor">
      <AnimatePresence initial={false} mode="popLayout">
        {jobs.map((j) => (
          <motion.div
            key={j.job_id}
            layout
            initial={{ opacity: 0, y: -10, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.94 }}
            transition={springs.enter}
            className="flex shrink-0 items-center gap-1 rounded-lg border border-unavail-line bg-unavail-bg py-0.5 pr-1 pl-1.5"
          >
            <span className="font-mono text-[11px] font-semibold text-[#3f1f7a]">{j.job_id}</span>
            {j.ops.map((o, i) =>
              o.status === 'waiting' ? (
                <motion.span
                  key={tokenId(j.job_id, o.op_no)}
                  layoutId={tokenId(j.job_id, o.op_no)}
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ ...springs.enter, delay: springs.stagger * (i + 1) }}
                  className={cx(TOKEN, 'border-idle-line bg-idle-bg text-idle-ink')}
                >
                  {o.op_no}
                </motion.span>
              ) : o.status === 'done' ? (
                // the token returns from its machine to the job card and becomes a check
                <motion.span
                  key={`done-${o.op_no}`}
                  layoutId={tokenId(j.job_id, o.op_no)}
                  initial={{ opacity: 0, scale: 0.6 }}
                  animate={{ opacity: 0.6, scale: 1 }}
                  transition={springs.travel}
                  className={cx(TOKEN, 'border-transparent bg-transparent text-idle-ink')}
                  title={`${j.job_id} · ${o.op_no} done`}
                >
                  ✓{o.op_no}
                </motion.span>
              ) : null,
            )}
          </motion.div>
        ))}
      </AnimatePresence>
      {jobs.length === 0 && (
        <span className="text-[11px] text-muted">Waiting for the first order…</span>
      )}
    </div>
  );
}

function LatestEvent({ feed }: { feed: SimulationState['feed'] }) {
  const springs = useSprings();
  const latest = feed[0];
  return (
    <div className="h-4 overflow-hidden" aria-live="polite">
      <AnimatePresence initial={false} mode="wait">
        {latest && (
          <motion.span
            key={latest.at + latest.text}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={springs.enter}
            className="block truncate font-mono text-[11px] text-ink-2"
          >
            {latest.text}
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}

function FloorMachine({ m, active }: { m: MachineView; active: boolean }) {
  const springs = useSprings();
  const ring = RING[m.state];
  const reduced = useReducedMotion();
  // with reduced motion the ring shows RUNNING by its colour only (rubric 8)
  const pulsing = active && m.state === 'RUNNING' && !reduced;
  const blink = useHeartbeatBlink(m);
  return (
    <motion.div
      initial={{ opacity: 0, x: -10 }}
      animate={{ opacity: 1, x: 0 }}
      transition={springs.enter}
      className="flex h-(--row-h) items-center gap-2.5 border-t border-floor-rule"
    >
      <span className="relative inline-flex h-6.5 w-6.5 shrink-0 items-center justify-center">
        <motion.span
          className="absolute inset-0 rounded-full border-[3px]"
          style={{ borderColor: ring }}
          animate={pulsing ? { scale: [1, 1.18], opacity: [1, 0.45] } : { scale: 1, opacity: 1 }}
          transition={pulsing ? springs.pulse : springs.enter}
        />
        <span
          className="h-2.5 w-2.5 rounded-full transition-colors"
          style={{ background: m.state === 'UNAVAILABLE' ? '#DDE1E6' : ring }}
        />
      </span>
      <div className="flex min-w-0 flex-auto flex-col">
        <span className="truncate font-mono text-xs font-semibold">
          {m.machine_id} · {m.state}
        </span>
        <span className="flex min-w-0 items-center gap-1 text-[11px] whitespace-nowrap text-muted">
          <AnimatePresence>
            {m.job_id && m.op_no !== null && (
              <motion.span
                key={tokenId(m.job_id, m.op_no)}
                layoutId={m.scripted ? undefined : tokenId(m.job_id, m.op_no)}
                initial={{ opacity: 0, scale: 0.7 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.7 }}
                transition={springs.travel}
                className={cx(TOKEN, 'border-live-soft bg-live-bg text-live-ink')}
              >
                {m.job_id} · {m.op_no}
              </motion.span>
            )}
          </AnimatePresence>
          {m.counter !== null ? (
            <>
              <Ticker value={m.counter} /> pcs
            </>
          ) : null}
          <span className="truncate">
            {m.counter !== null ? '· ' : ''}
            {m.operator_name ?? (m.state === 'UNAVAILABLE' ? 'powered off' : 'no session')}
          </span>
        </span>
      </div>
      <div className="flex flex-col items-end gap-0.5">
        <span
          data-gw={m.machine_id}
          className={cx(
            'inline-flex items-center gap-1 rounded-full px-1.5 py-px font-mono text-[10px] font-semibold whitespace-nowrap',
            m.link_up ? 'bg-live-bg text-live-ink' : 'bg-stale-bg text-stale-ink',
          )}
          title={m.adapter_instance_id}
        >
          {m.gateway_id}
          {m.link_up ? (
            <motion.span
              key={blink}
              initial={blink > 0 ? { opacity: 0.15, scale: 1.8 } : false}
              animate={{ opacity: 1, scale: 1 }}
              transition={springs.enter}
              aria-hidden="true"
            >
              ●
            </motion.span>
          ) : (
            ' link cut'
          )}
        </span>
        {/* chips pile up only while the link is cut; on restore they leave in a burst */}
        <BufferChips count={m.link_up ? 0 : m.buffered} />
      </div>
    </motion.div>
  );
}

/** The gateway's link light blinks for a heartbeat-only batch; heartbeats do not fly (PRD 9.2). */
function useHeartbeatBlink(m: MachineView): number {
  const seen = useRef({ batches: m.batches_sent, blinks: 0 });
  if (m.batches_sent !== seen.current.batches) {
    const b = m.last_batch;
    if (b && b.counts && b.heartbeats === b.size && b.counts.duplicate === 0)
      seen.current.blinks += 1;
    seen.current.batches = m.batches_sent;
  }
  return seen.current.blinks;
}

/** A rising counter ticks on the machine. */
function Ticker({ value }: { value: number }) {
  const springs = useSprings();
  return (
    <span className="relative inline-flex h-3.5 items-center overflow-hidden font-mono leading-none tabular-nums">
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={value}
          initial={{ y: -10, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 10, opacity: 0 }}
          transition={springs.enter}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

const MAX_CHIPS = 12;

/** Events waiting in the gateway: they pile up while the link is cut and drain in a burst on restore. */
function BufferChips({ count }: { count: number }) {
  const springs = useSprings();
  const shown = Math.min(count, MAX_CHIPS);
  return (
    <span
      className="inline-flex h-2.5 items-center gap-0.5"
      aria-label={`${count} events buffered`}
    >
      <AnimatePresence custom={shown}>
        {Array.from({ length: shown }, (_, i) => (
          <motion.span
            key={i}
            custom={i}
            initial={{ opacity: 0, scale: 0.3, y: -6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{
              opacity: 0,
              x: 28,
              transition: { ...springs.enter, delay: (MAX_CHIPS - i) * springs.stagger * 0.5 },
            }}
            transition={springs.enter}
            className="h-2.5 w-1.5 rounded-[2px] bg-stale-soft"
          />
        ))}
      </AnimatePresence>
      {count > MAX_CHIPS && (
        <span className="font-mono text-[10px] text-stale-ink">+{count - MAX_CHIPS}</span>
      )}
    </span>
  );
}
