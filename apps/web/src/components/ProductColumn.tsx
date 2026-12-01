import type { MachineStatusDto } from '@steelview/shared';
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LiveSite, useRows } from '../live';
import { age, clockShort, duration, useNow } from '../time';
import { ConfirmDialog, type ConfirmPrefill } from './ConfirmDialog';
import { IngestPanel, JobsPanel, ReconciliationPanel } from './Panels';
import { MachineTimeline } from './MachineTimeline';
import { Flash } from '../motion';
import { FreshnessPill, StatePill, cx } from './ui';

type Rows = ReturnType<typeof useRows>;

/** Steelview, the product (PRD 9.1, right): fed only by the server over SSE, never by simulator state. */
export function ProductColumn({
  siteId,
  live,
  rows,
  joined,
  onExpandedChange,
}: {
  siteId: string;
  live: LiveSite;
  rows: Rows;
  joined: boolean;
  onExpandedChange: (e: { machine: string; height: number } | null) => void;
}) {
  const now = useNow();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmPrefill | null>(null);
  const expandedRow = useRef<HTMLTableRowElement | null>(null);

  // the floor and the API strip leave the same room under an expanded row, to stay aligned
  useLayoutEffect(() => {
    if (!expanded || !expandedRow.current) return onExpandedChange(null);
    const el = expandedRow.current;
    const report = () =>
      onExpandedChange({ machine: expanded, height: el.getBoundingClientRect().height });
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [expanded, onExpandedChange]);
  useEffect(() => () => onExpandedChange(null), [onExpandedChange]);

  return (
    <main
      className={cx(
        'flex min-w-0 flex-[999_1_640px] flex-col gap-3.5 border border-line bg-white px-3 pb-4 sm:px-4',
        joined ? 'rounded-xl md:rounded-l-none md:border-l-0' : 'rounded-xl',
        // what the server last said, dimmed while we cannot hear it
        live.status === 'lost' && 'opacity-60 saturate-50',
      )}
      aria-busy={live.status !== 'open'}
    >
      <div className="flex h-[calc(var(--head-h)-36px)] items-end pb-2">
        <span className="text-xs font-semibold tracking-[.08em] text-live-ink uppercase">
          Steelview · what the server knows
        </span>
      </div>
      <div className="-mt-3.5 overflow-x-auto rounded-[10px] border border-line">
        <table className="w-full border-collapse sm:min-w-[680px] text-[13px]">
          <thead>
            <tr className="h-9 bg-panel text-left text-xs text-muted">
              <th className="px-3 font-semibold">Machine</th>
              <th className="px-2.5 font-semibold">State</th>
              <th className="hidden px-2.5 font-semibold sm:table-cell">Job · operation</th>
              <th className="px-2.5 font-semibold">Last seen</th>
              <th className="px-3 font-semibold">Parts</th>
            </tr>
          </thead>
          <tbody>
            {!live.received && (
              <tr className="h-(--row-h)">
                <td colSpan={5} className="border-t border-line-soft px-3 text-muted">
                  Waiting for the server…
                </td>
              </tr>
            )}
            {rows.machines.map((m) => {
              const version = live.versions.get(`machine:${m.machine_id}`) ?? 0;
              const isOpen = expanded === m.machine_id;
              return (
                <Fragment key={m.machine_id}>
                  <MachineRow
                    m={m}
                    now={now}
                    version={version}
                    expanded={isOpen}
                    onToggle={() => setExpanded(isOpen ? null : m.machine_id)}
                  />
                  {isOpen && (
                    <tr ref={expandedRow}>
                      <td colSpan={5} className="border-t border-line-soft p-2">
                        <MachineTimeline
                          siteId={siteId}
                          machine={m}
                          version={version}
                          onCollapse={() => setExpanded(null)}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(250px,1fr))] gap-3">
        <ReconciliationPanel
          rec={rows.reconciliation}
          version={live.versions.get('reconciliation') ?? 0}
          onConfirm={setConfirm}
        />
        <JobsPanel jobs={rows.jobs} versions={live.versions} />
        <IngestPanel ingest={rows.ingest} version={live.versions.get('ingest') ?? 0} now={now} />
      </div>
      {confirm && (
        <ConfirmDialog
          siteId={siteId}
          jobs={rows.jobs}
          prefill={confirm}
          onClose={() => setConfirm(null)}
        />
      )}
    </main>
  );
}

function MachineRow({
  m,
  now,
  version,
  expanded,
  onToggle,
}: {
  m: MachineStatusDto;
  now: number;
  version: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const s = m.session;
  const notLive = m.freshness !== 'LIVE';
  return (
    <Flash as="tr" version={version} className="h-(--row-h)">
      <td className="border-t border-line-soft px-3 py-1" data-row={m.machine_id}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} the timeline of ${m.machine_id}`}
          className="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left text-ink"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            className={cx('shrink-0 transition-transform', expanded && 'rotate-90')}
            aria-hidden="true"
          >
            <path
              d="M9 6l6 6-6 6"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          </svg>
          <span className="flex flex-col">
            <span className="font-mono font-semibold">{m.machine_id}</span>
            <span className="text-[11px] text-muted">
              {m.name}
              {/* phones: the job column is folded in here */}
              <span className="sm:hidden">
                {s ? ` · ${s.job_id} · op ${s.op_no} · ${s.operator_name}` : ' · no session'}
              </span>
            </span>
          </span>
        </button>
      </td>
      <td className="border-t border-line-soft px-2.5 py-1">
        <StatePill state={m.state} lastKnown={notLive} />
        {m.data_quality && (
          <span className="block text-[11px] font-semibold text-stale-ink">
            suspect data since {clockShort(m.data_quality.since)}
          </span>
        )}
      </td>
      <td className="hidden border-t border-line-soft px-2.5 py-1 sm:table-cell">
        {s ? (
          <>
            <span className="font-semibold">
              {s.job_id} · op {s.op_no}
            </span>
            <span className="block text-[11px] text-muted">
              {s.operator_name} · since {clockShort(s.opened_at)}
              {s.open_over_12h && (
                <span className="ml-1 rounded bg-stale-bg px-1 font-semibold text-stale-ink">
                  open {duration(s.opened_at, now)}
                </span>
              )}
            </span>
          </>
        ) : (
          <>
            <span className="font-semibold text-muted">No session</span>
            {m.state === 'UNAVAILABLE' && (
              <span className="block text-[11px] text-muted">controller not answering</span>
            )}
          </>
        )}
      </td>
      <td className="border-t border-line-soft px-2.5 py-1">
        <FreshnessPill freshness={m.freshness} />
        <span className="mt-0.5 block text-[11px] text-ink-2">
          {!m.last_seen_at
            ? 'never reported'
            : m.freshness === 'LIVE'
              ? age(m.last_seen_at, now)
              : `${clockShort(m.last_seen_at)} · ${age(m.last_seen_at, now)}`}
        </span>
      </td>
      <td className="border-t border-line-soft px-3 py-1">
        <span className="font-mono text-lg font-semibold">{s ? s.parts_counted : '—'}</span>
        {s?.possibly_incomplete && (
          <span className="block text-[11px] font-semibold text-stale-ink">may be incomplete</span>
        )}
      </td>
    </Flash>
  );
}
