import type { MachineState, Quality, Signal } from '@steelview/shared';

/**
 * Machine timeline and parts counting, computed on read (PRD 2). Pure: no database, no clock.
 * Every rule of PRD 2.7 lives here so it can be read and unit-tested on its own.
 */

export interface TimelineEvent {
  event_id: string;
  adapter_instance_id: string;
  source_sequence: number;
  observed_at: Date;
  signal: Signal;
  /** Already validated on ingest: MachineState for `state`, integer ≥ 0 for `parts_count`, null for heartbeats. */
  value: unknown;
  quality: Quality;
}

export interface TimelineContext {
  machine_id: string;
  /** Range [from, to). */
  from: Date;
  to: Date;
  /** Last `good` parts_count reading before `from`: the counter baseline. */
  baseline: TimelineEvent | null;
  /** Last `state` event before `from`: the initial state. */
  initialState: TimelineEvent | null;
  /** Last event of any signal before `from`: seeds lastSeenAt, so a gap that began earlier is seen. */
  lastBefore: TimelineEvent | null;
  /**
   * Longest silence between consecutive observations from the baseline up to `lastBefore`, i.e. the
   * part of the first segment that lies before `from` (QA P2-9). 0 or absent when there is none.
   */
  holeBeforeFromMs?: number;
}

export interface TimelineConfig {
  /** Longest silence between two counter readings before the segment is flagged `gap` (3 heartbeats). */
  gapThresholdMs: number;
  /** null = plausibility check off (PRD 2.5). */
  maxPartsPerMinute: number | null;
}

export interface Reading {
  event_id: string;
  observed_at: Date;
  value: number;
}

export type Verdict = 'baseline' | 'reset' | 'counted';
export type SegmentFlag = 'gap' | 'implausible';

export interface CounterSegment {
  /** Previous good reading; null for the `baseline` verdict. */
  from: Reading | null;
  to: Reading;
  verdict: Verdict;
  parts: number;
  flags: SegmentFlag[];
  /** Longest silence in the observed timeline inside this segment. */
  max_hole_ms: number;
}

export interface StateInterval {
  state: MachineState;
  from: Date;
  /** null = still current at the end of the range. */
  to: Date | null;
}

export interface UncertainReading {
  event_id: string;
  signal: Signal;
  observed_at: Date;
  value: unknown;
  quality: Quality;
}

export interface ClockAnomaly {
  adapter_instance_id: string;
  kind: 'clock_jumped_backwards' | 'overlapping_runs';
  observed_at: Date;
  detail: string;
}

export interface Timeline {
  machine_id: string;
  from: Date;
  to: Date;
  stateIntervals: StateInterval[];
  segments: CounterSegment[];
  partsCounted: number;
  flaggedSegments: CounterSegment[];
  /** quality != good: stored and shown greyed, never counted (PRD 2.4). */
  uncertainReadings: UncertainReading[];
  clockAnomalies: ClockAnomaly[];
  /** max(observed_at) over the range's events, any signal. */
  lastSeenAt: Date | null;
  eventCount: number;
}

const t = (d: Date) => d.getTime();

/** Timeline order: observed_at, then source_sequence (PRD 1.4); event_id only makes ties deterministic. */
export function compareEvents(a: TimelineEvent, b: TimelineEvent): number {
  return (
    t(a.observed_at) - t(b.observed_at) ||
    a.source_sequence - b.source_sequence ||
    (a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0)
  );
}

const toReading = (e: TimelineEvent): Reading => ({
  event_id: e.event_id,
  observed_at: e.observed_at,
  value: e.value as number,
});

export function buildTimeline(
  context: TimelineContext,
  events: readonly TimelineEvent[],
  config: TimelineConfig,
): Timeline {
  // Defensive: the store never holds two rows with one event_id, but the function must not
  // depend on arrival order or on duplicates in its input.
  const seen = new Set<string>();
  const ordered = events
    .filter((e) => {
      if (
        seen.has(e.event_id) ||
        t(e.observed_at) < t(context.from) ||
        t(e.observed_at) >= t(context.to)
      ) {
        return false;
      }
      seen.add(e.event_id);
      return true;
    })
    .sort(compareEvents);

  const stateIntervals: StateInterval[] = [];
  const segments: CounterSegment[] = [];
  const uncertainReadings: UncertainReading[] = [];
  let current: StateInterval | null = null;
  if (context.initialState && context.initialState.quality === 'good') {
    current = { state: context.initialState.value as MachineState, from: context.from, to: null };
    stateIntervals.push(current);
  }

  let prevGood: Reading | null = context.baseline ? toReading(context.baseline) : null;
  // The last observation before `from` (query 4) seeds lastSeenAt, so a silence that began before
  // the range is measured from where it really began. With no earlier event there is no baseline
  // either, so the first reading in the range starts the count and no hole before it matters.
  let lastSeenAt: Date | null = context.lastBefore?.observed_at ?? null;
  let lastObservedAt = lastSeenAt ? t(lastSeenAt) : t(context.from);
  // A hole wholly before `from` still belongs to the first segment, which starts at the baseline.
  let maxHole = context.baseline ? (context.holeBeforeFromMs ?? 0) : 0;

  for (const e of ordered) {
    const at = t(e.observed_at);
    maxHole = Math.max(maxHole, at - lastObservedAt);
    lastObservedAt = at;
    lastSeenAt = e.observed_at;

    if (e.quality !== 'good') {
      if (e.signal !== 'heartbeat') {
        uncertainReadings.push({
          event_id: e.event_id,
          signal: e.signal,
          observed_at: e.observed_at,
          value: e.value,
          quality: e.quality,
        });
      }
      continue;
    }

    if (e.signal === 'state') {
      const state = e.value as MachineState;
      if (current?.state === state) continue;
      if (current) current.to = e.observed_at;
      current = { state, from: e.observed_at, to: null };
      stateIntervals.push(current);
      continue;
    }

    if (e.signal === 'parts_count') {
      const reading = toReading(e);
      segments.push(segmentFrom(prevGood, reading, maxHole, config));
      prevGood = reading;
      maxHole = 0;
    }
  }

  const flaggedSegments = segments.filter((s) => s.flags.length > 0);
  return {
    machine_id: context.machine_id,
    from: context.from,
    to: context.to,
    stateIntervals,
    segments,
    partsCounted: segments.reduce((sum, s) => sum + s.parts, 0),
    flaggedSegments,
    uncertainReadings,
    clockAnomalies: findClockAnomalies(ordered),
    lastSeenAt,
    eventCount: ordered.length,
  };
}

function segmentFrom(
  prev: Reading | null,
  reading: Reading,
  maxHole: number,
  config: TimelineConfig,
): CounterSegment {
  if (!prev) {
    return { from: null, to: reading, verdict: 'baseline', parts: 0, flags: [], max_hole_ms: 0 };
  }
  // A lower reading is a restart, manual reset or overflow: the counter started again from 0 (PRD 2.2).
  const verdict: Verdict = reading.value < prev.value ? 'reset' : 'counted';
  const parts = verdict === 'reset' ? reading.value : reading.value - prev.value;
  const flags: SegmentFlag[] = [];
  if (maxHole > config.gapThresholdMs) flags.push('gap');
  if (config.maxPartsPerMinute !== null) {
    const minutes = (t(reading.observed_at) - t(prev.observed_at)) / 60_000;
    if (parts > config.maxPartsPerMinute * minutes) flags.push('implausible');
  }
  return { from: prev, to: reading, verdict, parts, flags, max_hole_ms: maxHole };
}

/**
 * Clock checks of PRD 1.4: within one adapter run the sequence must not go up while observed_at
 * goes down; a run must not start before the previous run of the machine ended. Flags only.
 */
function findClockAnomalies(ordered: readonly TimelineEvent[]): ClockAnomaly[] {
  const runs = new Map<string, TimelineEvent[]>();
  for (const e of ordered) {
    const run = runs.get(e.adapter_instance_id);
    if (run) run.push(e);
    else runs.set(e.adapter_instance_id, [e]);
  }

  const anomalies: ClockAnomaly[] = [];
  const spans: { id: string; first: number; last: number }[] = [];
  for (const [id, events] of runs) {
    const bySequence = [...events].sort((a, b) => a.source_sequence - b.source_sequence);
    for (let i = 1; i < bySequence.length; i++) {
      const prev = bySequence[i - 1]!;
      const cur = bySequence[i]!;
      if (t(cur.observed_at) < t(prev.observed_at)) {
        anomalies.push({
          adapter_instance_id: id,
          kind: 'clock_jumped_backwards',
          observed_at: cur.observed_at,
          detail: `sequence ${prev.source_sequence}→${cur.source_sequence} but observed_at went back ${
            (t(prev.observed_at) - t(cur.observed_at)) / 1000
          } s`,
        });
      }
    }
    spans.push({
      id,
      first: t(events[0]!.observed_at),
      last: t(events[events.length - 1]!.observed_at),
    });
  }

  spans.sort((a, b) => a.first - b.first);
  for (let i = 1; i < spans.length; i++) {
    const later = spans[i]!;
    const endedLatest = spans.slice(0, i).reduce((m, s) => Math.max(m, s.last), -Infinity);
    if (later.first < endedLatest) {
      anomalies.push({
        adapter_instance_id: later.id,
        kind: 'overlapping_runs',
        observed_at: new Date(later.first),
        detail: 'run starts before the previous run of this machine ended',
      });
    }
  }
  return anomalies;
}
