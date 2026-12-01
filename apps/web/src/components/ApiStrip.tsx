import type { MachineView, SimulationState } from '@steelview/simulator';
import { Fragment } from 'react';
import { useNow } from '../time';
import { cx } from './ui';

/**
 * The boundary (PRD 9.1, middle): everything crossing it is a real API call. Each row shows that
 * machine's gateway's latest batch, on the line of the product row it changes.
 */
export function ApiStrip({
  state,
  expanded,
}: {
  state: SimulationState;
  expanded: { machine: string; height: number } | null;
}) {
  const now = useNow(500);
  const machines = [...state.machines].sort((a, b) => a.machine_id.localeCompare(b.machine_id));
  return (
    <div
      className="hidden w-16 shrink-0 flex-col items-center bg-strip text-white md:flex"
      aria-label="API boundary"
    >
      <div className="flex h-(--head-h) items-end justify-center pb-2">
        <span className="font-mono text-[10px] tracking-[.08em] text-strip-ink [writing-mode:vertical-rl] rotate-180">
          API · /v1/ingest
        </span>
      </div>
      {machines.map((m) => (
        <Fragment key={m.machine_id}>
          <div className="flex h-(--row-h) items-center justify-center">
            <Packet m={m} now={now} />
          </div>
          {expanded?.machine === m.machine_id && (
            <div style={{ height: expanded.height }} aria-hidden="true" />
          )}
        </Fragment>
      ))}
    </div>
  );
}

function Packet({ m, now }: { m: MachineView; now: number }) {
  const base =
    'inline-flex rounded-md px-1.5 py-[3px] font-mono text-[10px] font-bold whitespace-nowrap';
  if (!m.link_up)
    return (
      <span className={cx(base, 'bg-stale-bg text-stale-ink')} title={`${m.buffered} buffered`}>
        ✕ {m.buffered}
      </span>
    );
  const b = m.last_batch;
  if (!b) return null;
  const recent = now - b.at.getTime() < 2000;
  if (!b.counts)
    return (
      <span className={cx(base, 'bg-stale-bg text-stale-ink')} title="no answer: kept for resend">
        ⟳ {b.size}
      </span>
    );
  const dupOnly = b.counts.accepted === 0 && b.counts.duplicate > 0;
  const parked = b.counts.quarantined + b.counts.rejected > 0;
  const style = parked
    ? 'bg-reject-bg text-reject-ink'
    : dupOnly
      ? 'bg-dup-bg text-ink-2'
      : 'bg-live-bg text-live-ink';
  const label = dupOnly ? `dup ×${b.counts.duplicate}` : `×${b.size} →`;
  return (
    <span className={cx(base, style, !recent && 'opacity-35')} title={JSON.stringify(b.counts)}>
      {label}
    </span>
  );
}
