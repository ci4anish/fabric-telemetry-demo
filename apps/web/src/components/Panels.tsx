import type {
  IngestRowDto,
  JobProgressDto,
  ReconciliationItemDto,
  ReconciliationRowDto,
} from '@steelview/shared';
import { clock, clockShort, duration } from '../time';
import type { ConfirmPrefill } from './ConfirmDialog';
import { Button, Panel, cx } from './ui';

const KIND_LABEL: Record<ReconciliationItemDto['kind'], string> = {
  no_session: 'NO SESSION',
  gap: 'DATA GAP',
  implausible: 'IMPLAUSIBLE',
  session_boundary: 'SESSION BOUNDARY',
};

function explain(i: ReconciliationItemDto): string {
  const op = i.session ? `${i.session.job_id} · op ${i.session.op_no}` : null;
  switch (i.kind) {
    case 'no_session':
      return `${i.parts} parts counted while no session was open. Not credited to any job.`;
    case 'gap':
      return `${i.parts} parts counted across ${i.from ? duration(i.from, i.to) : 'a stretch'} with no data from the machine${op ? `, credited to ${op}` : ''}. Counted from two real readings, but nobody saw them made.`;
    case 'implausible':
      return `+${i.parts} parts faster than this machine can make them${op ? `, credited to ${op}` : ''}: a wrong register or mapping?`;
    case 'session_boundary':
      return `${i.parts} parts on the boundary${i.previous_session ? ` between ${i.previous_session.job_id} and ${i.session?.job_id}` : ` before ${i.session?.job_id} opened`}, credited to ${op}. Readings cannot place them on either side.`;
  }
}

/** Read-only reconciliation list (PRD 4.2): no-session first; the only action prefills a confirmation. */
export function ReconciliationPanel({
  rec,
  version,
  onConfirm,
}: {
  rec: ReconciliationRowDto | undefined;
  version: number;
  onConfirm: (p: ConfirmPrefill) => void;
}) {
  const items = rec?.items ?? [];
  return (
    <Panel
      title={`Reconciliation · ${rec?.window_hours ?? 24} h`}
      tone={items.length > 0 ? 'warn' : undefined}
      aside={
        <span
          className={cx(
            'font-mono text-[13px] font-semibold',
            items.length > 0 ? 'text-stale-ink' : 'text-muted',
          )}
        >
          {items.length}
        </span>
      }
    >
      <div
        key={version}
        className={cx('flex max-h-[420px] flex-col gap-2 overflow-y-auto', version > 1 && 'flash')}
      >
        {items.length === 0 && (
          <span className="text-xs text-muted">
            Nothing to reconcile: every counted part is inside a session, with no gaps or
            implausible jumps.
          </span>
        )}
        {items.map((i) => (
          <article
            key={i.id}
            className="flex flex-col gap-1 rounded-lg border border-[#f0d3b0] bg-white p-2"
          >
            <span className="font-mono text-xs font-semibold">
              {i.machine_id} ·{' '}
              {i.from ? `${clockShort(i.from)}–${clockShort(i.to)}` : clockShort(i.to)}
            </span>
            <span className="self-start rounded bg-stale-bg px-1.5 py-px text-[11px] font-bold text-stale-ink">
              {KIND_LABEL[i.kind]}
            </span>
            <span className="text-xs leading-snug">{explain(i)}</span>
            {i.confirmed_so_far_pcs !== null && (
              <span className="text-[11px] text-muted">
                Confirmed so far for {i.session?.job_id} · op {i.session?.op_no}:{' '}
                {i.confirmed_so_far_pcs}
              </span>
            )}
            <Button
              className="min-h-10 self-start"
              onClick={() =>
                onConfirm({
                  operationId: i.prefill.operation_id,
                  sessionId: i.prefill.session_id,
                  goodPcs: i.prefill.good_pcs,
                  context: `${KIND_LABEL[i.kind]} · ${i.machine_id} · ${clock(i.to)}`,
                })
              }
            >
              Confirm operation…
            </Button>
          </article>
        ))}
      </div>
    </Panel>
  );
}

/** Confirmed vs estimate (PRD 8.3): the estimate is drawn behind and never reaches 100 % on its own. */
export function JobsPanel({
  jobs,
  versions,
}: {
  jobs: JobProgressDto[];
  versions: Map<string, number>;
}) {
  return (
    <Panel
      title="Jobs · progress"
      aside={<span className="text-[11px] text-muted">confirmed · est.</span>}
    >
      <div className="flex max-h-[420px] flex-col gap-2.5 overflow-y-auto">
        {jobs.length === 0 && <span className="text-xs text-muted">No jobs yet.</span>}
        {[...jobs].reverse().map((j) => {
          const v = versions.get(`job:${j.job_id}`) ?? 0;
          return (
            <div
              key={`${j.job_id}:${v}`}
              className={cx('flex flex-col gap-1 rounded', v > 1 && 'flash')}
            >
              <div className="flex justify-between text-[11px]">
                <span className="font-mono font-semibold">{j.job_id}</span>
                <span className="text-muted">
                  {j.confirmed_pct}% · est. {j.estimate_pct}%
                </span>
              </div>
              <div
                className="relative h-1.5 overflow-hidden rounded-[3px] bg-line-soft"
                role="img"
                aria-label={`${j.job_id}: ${j.confirmed_pct}% confirmed, estimate ${j.estimate_pct}%`}
              >
                <div
                  className="absolute inset-y-0 left-0 bg-live-soft"
                  style={{ width: `${j.estimate_pct}%` }}
                />
                <div
                  className="absolute inset-y-0 left-0 bg-live"
                  style={{ width: `${j.confirmed_pct}%` }}
                />
              </div>
              <div className="flex flex-col text-[11px] text-muted">
                {j.operations.map((o) => (
                  <span key={o.operation_id}>
                    {o.op_no} {o.name}: counted {o.counted_pcs} · confirmed {o.confirmed_good_pcs}/
                    {o.planned_qty_pcs}
                    {o.confirmed_rejected_pcs > 0 && ` (+${o.confirmed_rejected_pcs} rejected)`}
                    {o.possibly_incomplete && (
                      <b className="ml-1 text-stale-ink">
                        ⚠ no data from {o.stale_machines.join(', ')}, count may be incomplete
                      </b>
                    )}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

const RESULT_STYLE = {
  accepted: 'bg-live-bg text-live-ink',
  duplicate: 'bg-dup-bg text-ink-2',
  conflict: 'bg-unavail-bg text-unavail-ink',
  quarantined: 'bg-stale-bg text-stale-ink',
  rejected: 'bg-reject-bg text-reject-ink',
} as const;

/** Ingest results (duplicates counted though never stored) and the latest parked events (PRD 1.5). */
export function IngestPanel({
  ingest,
  version,
  now,
}: {
  ingest: IngestRowDto | undefined;
  version: number;
  now: number;
}) {
  void now;
  return (
    <Panel title="Ingest">
      <div key={version} className={cx('grid grid-cols-2 gap-1.5', version > 1 && 'flash')}>
        {(Object.keys(RESULT_STYLE) as (keyof typeof RESULT_STYLE)[]).map((k) => (
          <div
            key={k}
            className={cx('flex flex-col gap-px rounded-md px-2 py-1.5', RESULT_STYLE[k])}
          >
            <span className="text-[10px] font-semibold capitalize">{k}</span>
            <span className="font-mono text-[15px] font-semibold">
              {(ingest?.counts[k] ?? 0).toLocaleString('en-US')}
            </span>
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-semibold text-muted">
          Latest quarantined and rejected
        </span>
        {(ingest?.latest_parked.length ?? 0) === 0 && (
          <span className="text-[11px] text-muted">none</span>
        )}
        {ingest?.latest_parked.map((p) => (
          <span
            key={p.id}
            className="truncate font-mono text-[11px]"
            title={p.event_id ?? undefined}
          >
            <span
              className={cx(
                'mr-1 rounded px-1 font-semibold',
                p.kind === 'rejected' ? RESULT_STYLE.rejected : RESULT_STYLE.quarantined,
              )}
            >
              {p.kind}
            </span>
            {p.reason} · {p.machine_id ?? '?'} · {clock(p.received_at)}
          </span>
        ))}
      </div>
    </Panel>
  );
}
