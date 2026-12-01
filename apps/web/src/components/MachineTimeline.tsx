import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type {
  CounterSegmentDto,
  MachineStatusDto,
  TimelineDto,
  UncertainReadingDto,
} from '@steelview/shared';
import { getJson } from '../api';
import { clock, useNow } from '../time';
import { Button, cx } from './ui';

const STATE_BAR: Record<string, string> = {
  RUNNING: 'bg-live text-white',
  IDLE: 'bg-idle-bg text-idle-ink',
  STOPPED: 'bg-stale-bg text-stale-ink',
  UNAVAILABLE: 'bg-unavail-bg text-unavail-ink',
};

/**
 * The expanded machine row (PRD 9.1): the machine timeline from GET /v1/machines/:id/timeline,
 * refetched whenever the server pushes a change of this machine's row.
 */
export function MachineTimeline({
  siteId,
  machine,
  version,
  onCollapse,
}: {
  siteId: string;
  machine: MachineStatusDto;
  version: number;
  onCollapse: () => void;
}) {
  const from = machine.session?.opened_at;
  const q = useQuery({
    queryKey: ['timeline', siteId, machine.machine_id, from ?? '24h', version],
    queryFn: () =>
      getJson<TimelineDto>(
        `/v1/machines/${machine.machine_id}/timeline?site=${siteId}${from ? `&from=${encodeURIComponent(from)}` : ''}`,
      ),
    placeholderData: keepPreviousData,
  });
  const now = useNow();
  const tl = q.data;
  return (
    <div className="flex flex-col gap-3 rounded-[10px] border border-live-soft bg-live-wash p-3 sm:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-semibold">
          {machine.machine_id} · timeline{' '}
          {from ? `of the current session (since ${clock(from)})` : 'of the last 24 h'}
        </span>
        <Button onClick={onCollapse}>Collapse</Button>
      </div>
      {q.isError && (
        <span className="text-[13px] text-reject-ink">
          Could not load the timeline: {String(q.error)}
        </span>
      )}
      {!tl && !q.isError && <span className="text-[13px] text-muted">Loading…</span>}
      {tl && (
        <>
          <StateBar tl={tl} now={now} />
          <Segments tl={tl} />
          <Summary tl={tl} />
        </>
      )}
    </div>
  );
}

function StateBar({ tl, now }: { tl: TimelineDto; now: number }) {
  if (tl.state_intervals.length === 0)
    return <Section label="State">no state reported in this range</Section>;
  const end = Math.min(now, Date.parse(tl.to));
  return (
    <Section label="State">
      <div className="flex h-6.5 overflow-hidden rounded-md font-mono text-[11px] font-semibold">
        {tl.state_intervals.map((i) => {
          const ms = Math.max(1, (i.to ? Date.parse(i.to) : end) - Date.parse(i.from));
          return (
            <span
              key={i.from}
              style={{ flex: `${ms} 1 0` }}
              className={cx(
                // short states keep a readable minimum width; the full label is in the tooltip
                'flex min-w-[7.5rem] items-center overflow-hidden px-2 text-ellipsis whitespace-nowrap',
                STATE_BAR[i.state],
              )}
              title={`${i.state} ${clock(i.from)}–${i.to ? clock(i.to) : 'now'}`}
            >
              {i.state} {clock(i.from)}
              {i.to ? `–${clock(i.to)}` : ' → now'}
            </span>
          );
        })}
      </div>
    </Section>
  );
}

type Chip =
  | { at: string; kind: 'segment'; s: CounterSegmentDto }
  | { at: string; kind: 'uncertain'; u: UncertainReadingDto };
const MAX_CHIPS = 40;

function Segments({ tl }: { tl: TimelineDto }) {
  // every segment with parts, a flag or a reset, plus the uncertain readings; zero increases are summed up
  const shown: Chip[] = [
    ...tl.segments
      .filter((s) => s.parts > 0 || s.flags.length > 0 || s.verdict !== 'counted')
      .map((s) => ({ at: s.to.observed_at, kind: 'segment' as const, s })),
    ...tl.uncertain_readings
      .filter((u) => u.signal === 'parts_count')
      .map((u) => ({ at: u.observed_at, kind: 'uncertain' as const, u })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const unchanged = tl.segments.filter(
    (s) => s.parts === 0 && s.verdict === 'counted' && s.flags.length === 0,
  ).length;
  const hidden = Math.max(0, shown.length - MAX_CHIPS);
  return (
    <Section label="Counter segments">
      <div className="flex flex-wrap gap-1.5 font-mono text-xs">
        {hidden > 0 && <span className="px-1 py-1 text-muted">… {hidden} earlier</span>}
        {shown
          .slice(hidden)
          .map((c) =>
            c.kind === 'segment' ? (
              <SegmentChip key={c.s.to.event_id} s={c.s} />
            ) : (
              <UncertainChip key={c.u.event_id} u={c.u} />
            ),
          )}
        {shown.length === 0 && (
          <span className="text-muted">no counter readings in this range</span>
        )}
      </div>
      {unchanged > 0 && (
        <span className="text-[11px] text-muted">
          + {unchanged} readings without change (+0), not shown
        </span>
      )}
    </Section>
  );
}

function SegmentChip({ s }: { s: CounterSegmentDto }) {
  if (s.verdict === 'baseline' || !s.from) {
    return (
      <span className="rounded-md bg-[#f1f3f5] px-2 py-1 text-ink-2">
        {clock(s.to.observed_at)} · {s.to.value} · baseline
      </span>
    );
  }
  const range = `${clock(s.from.observed_at)}→${clock(s.to.observed_at)} · ${s.from.value}→${s.to.value}`;
  return (
    <span
      className={cx(
        'rounded-md px-2 py-1',
        s.flags.length > 0
          ? 'border border-stale-soft bg-stale-bg text-stale-ink'
          : s.verdict === 'reset'
            ? 'bg-unavail-bg text-unavail-ink'
            : 'bg-live-bg text-live-ink',
      )}
    >
      {range} · {s.verdict === 'reset' ? `reset +${s.parts}` : `+${s.parts}`}
      {s.flags.map((f) => (
        <b key={f} className="ml-1 uppercase">
          {f}
        </b>
      ))}
    </span>
  );
}

function UncertainChip({ u }: { u: UncertainReadingDto }) {
  return (
    <span className="rounded-md border border-dashed border-[#c9ced6] bg-white px-2 py-1 text-faint line-through">
      {clock(u.observed_at)} · {String(u.value)} · {u.quality}, not counted
    </span>
  );
}

/** "0→8→…→40 = 40, 40→2 reset +2, total 42; duplicates received …: 205, added 0" (PRD 9.1). */
function Summary({ tl }: { tl: TimelineDto }) {
  const parts: string[] = [];
  let chain: number[] = [];
  let chainSum = 0;
  const flush = () => {
    if (chain.length > 1 && chainSum > 0)
      parts.push(
        `${chain.length > 3 ? `${chain[0]}→…→${chain[chain.length - 1]}` : chain.join('→')} = ${chainSum}`,
      );
    chain = [];
    chainSum = 0;
  };
  for (const s of tl.segments) {
    if (s.verdict === 'baseline') {
      flush();
      chain = [s.to.value];
    } else if (s.verdict === 'reset') {
      flush();
      parts.push(`${s.from!.value}→${s.to.value} reset +${s.parts}`);
      chain = [s.to.value];
    } else {
      if (chain.length === 0) chain = [s.from!.value];
      if (s.parts > 0) chain.push(s.to.value);
      chainSum += s.parts;
    }
  }
  flush();
  const gaps = tl.flagged_segments.filter((s) => s.flags.includes('gap')).length;
  const implausible = tl.flagged_segments.filter((s) => s.flags.includes('implausible')).length;
  const dup = tl.ingest_receipts.duplicate;
  return (
    <p className="m-0 text-[13px] leading-relaxed">
      <b>{tl.parts_counted} counted</b>
      {parts.length > 0 && <> = {parts.join(', ')}</>} ·{' '}
      {gaps === 0 ? 'no gaps' : `${gaps} gap${gaps > 1 ? 's' : ''} (counted, flagged)`}
      {implausible > 0 && ` · ${implausible} implausible (counted, flagged)`}
      {tl.uncertain_readings.length > 0 &&
        ` · ${tl.uncertain_readings.length} uncertain readings not counted`}
      {tl.clock_anomalies.length > 0 &&
        ` · ${tl.clock_anomalies.length} clock anomal${tl.clock_anomalies.length > 1 ? 'ies' : 'y'}`}{' '}
      · duplicates received for this machine: {dup}, added 0
    </p>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-muted">{label}</span>
      {children}
    </div>
  );
}
