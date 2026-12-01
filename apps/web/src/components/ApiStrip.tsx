import type { SimulationState } from '@steelview/simulator';
import { Fragment } from 'react';
import { cx } from './ui';

/**
 * The boundary (PRD 9.1, middle): everything crossing it is a real API call. Each machine has a
 * track on its row; the packet layer flies batches along it. A cut link shows on its track.
 */
export function ApiStrip({
  state,
  expanded,
}: {
  state: SimulationState;
  expanded: { machine: string; height: number } | null;
}) {
  const machines = [...state.machines].sort((a, b) => a.machine_id.localeCompare(b.machine_id));
  return (
    <div
      className="hidden w-16 shrink-0 flex-col items-center bg-strip text-white md:flex"
      aria-label="API boundary"
    >
      <div className="flex h-(--head-h) items-end justify-center pb-2">
        <span className="rotate-180 font-mono text-[10px] tracking-[.08em] text-strip-ink [writing-mode:vertical-rl]">
          API · /v1/ingest
        </span>
      </div>
      {machines.map((m) => (
        <Fragment key={m.machine_id}>
          <div className="relative flex h-(--row-h) w-full items-center justify-center">
            <span
              className={cx(
                'absolute inset-x-1 top-1/2 h-px',
                m.link_up ? 'bg-strip-2' : 'bg-stale/60',
              )}
            />
            {!m.link_up && (
              <span
                className="relative rounded-md bg-stale-bg px-1 font-mono text-[10px] font-bold text-stale-ink"
                title={`${m.buffered} buffered`}
              >
                ✕
              </span>
            )}
          </div>
          {expanded?.machine === m.machine_id && (
            <div style={{ height: expanded.height }} aria-hidden="true" />
          )}
        </Fragment>
      ))}
    </div>
  );
}
