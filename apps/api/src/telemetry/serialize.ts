import type { CounterSegmentDto, ReadingDto, TimelineDto } from '@steelview/shared';
import type { CounterSegment, Reading, Timeline } from './build-timeline';

const iso = (d: Date) => d.toISOString();
const reading = (r: Reading): ReadingDto => ({
  event_id: r.event_id,
  observed_at: iso(r.observed_at),
  value: r.value,
});

export const segmentDto = (s: CounterSegment): CounterSegmentDto => ({
  from: s.from ? reading(s.from) : null,
  to: reading(s.to),
  verdict: s.verdict,
  parts: s.parts,
  flags: s.flags,
  max_hole_ms: s.max_hole_ms,
});

export function timelineDto(
  siteId: string,
  tl: Timeline,
  ingest_receipts: TimelineDto['ingest_receipts'],
): TimelineDto {
  return {
    site_id: siteId,
    machine_id: tl.machine_id,
    from: iso(tl.from),
    to: iso(tl.to),
    state_intervals: tl.stateIntervals.map((i) => ({
      state: i.state,
      from: iso(i.from),
      to: i.to ? iso(i.to) : null,
    })),
    segments: tl.segments.map(segmentDto),
    parts_counted: tl.partsCounted,
    flagged_segments: tl.flaggedSegments.map(segmentDto),
    uncertain_readings: tl.uncertainReadings.map((u) => ({
      ...u,
      observed_at: iso(u.observed_at),
    })),
    clock_anomalies: tl.clockAnomalies.map((a) => ({ ...a, observed_at: iso(a.observed_at) })),
    last_seen_at: tl.lastSeenAt ? iso(tl.lastSeenAt) : null,
    event_count: tl.eventCount,
    ingest_receipts,
  };
}
