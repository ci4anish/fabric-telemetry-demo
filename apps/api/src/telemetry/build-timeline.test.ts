import { randomUUID } from 'node:crypto';
import type { Quality, Signal } from '@steelview/shared';
import { describe, expect, it } from 'vitest';
import {
  buildTimeline,
  type TimelineConfig,
  type TimelineContext,
  type TimelineEvent,
} from './build-timeline';

const DAY = '2026-03-02';
const at = (hhmmss: string) => new Date(`${DAY}T${hhmmss.length === 5 ? `${hhmmss}:00` : hhmmss}Z`);

let seq = 0;
function ev(
  signal: Signal,
  time: string,
  value: unknown,
  opts: { quality?: Quality; run?: string; seq?: number } = {},
): TimelineEvent {
  return {
    event_id: randomUUID(),
    adapter_instance_id: opts.run ?? 'gw-01:boot-1',
    source_sequence: opts.seq ?? ++seq,
    observed_at: at(time),
    signal,
    value,
    quality: opts.quality ?? 'good',
  };
}
const count = (time: string, v: number, opts?: Parameters<typeof ev>[3]) =>
  ev('parts_count', time, v, opts);
const state = (time: string, v: string, opts?: Parameters<typeof ev>[3]) =>
  ev('state', time, v, opts);
const beat = (time: string, opts?: Parameters<typeof ev>[3]) => ev('heartbeat', time, null, opts);

/** Heartbeats every 10 s in [from, to]. */
function beats(from: string, to: string): TimelineEvent[] {
  const out: TimelineEvent[] = [];
  for (let t = at(from).getTime(); t <= at(to).getTime(); t += 10_000) {
    out.push(beat(new Date(t).toISOString().slice(11, 19)));
  }
  return out;
}

const config: TimelineConfig = { gapThresholdMs: 30_000, maxPartsPerMinute: null };
const ctx = (
  from = '08:00',
  to = '12:00',
  extra: Partial<TimelineContext> = {},
): TimelineContext => ({
  machine_id: 'cutter-01',
  from: at(from),
  to: at(to),
  baseline: null,
  initialState: null,
  lastBefore: null,
  ...extra,
});

/**
 * The brief's telemetry fixture for cutter-01 (PRD 10.4), in delivery order: RUNNING at 09:05,
 * counter 0→8→16→24→32→40 every 5 min, the 09:20 reading twice, STOPPED at 09:31 delivered before
 * a RUNNING observed at 09:30, RUNNING and counter 2 at 09:32; heartbeats every 10 s (buffered
 * through the 35-minute outage), and the replay of every event from 09:00 onwards at the end.
 */
function briefFixture(): TimelineEvent[] {
  const r20 = count('09:20', 24);
  const delivered = [
    ...beats('09:00:00', '10:07:20'),
    count('09:05', 0),
    state('09:05', 'RUNNING'),
    count('09:10', 8),
    count('09:15', 16),
    r20,
    r20,
    count('09:25', 32),
    count('09:30', 40),
    state('09:31', 'STOPPED'),
    state('09:30', 'RUNNING'), // observed 09:30, delivered after the 09:31 STOPPED
    state('09:32', 'RUNNING'),
    count('09:32', 2),
  ];
  return [...delivered, ...delivered]; // the full replay
}

function shuffle<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

describe('buildTimeline (step 3.1, PRD 2.7)', () => {
  it('brief fixture: 0→…→40 counted 40, 40→2 reset 2, total 42, and the state intervals', () => {
    const tl = buildTimeline(ctx('09:00', '10:10'), briefFixture(), config);
    expect(tl.partsCounted).toBe(42);
    expect(tl.segments.map((s) => [s.verdict, s.parts])).toEqual([
      ['baseline', 0],
      ['counted', 8],
      ['counted', 8],
      ['counted', 8],
      ['counted', 8],
      ['counted', 8],
      ['reset', 2],
    ]);
    expect(tl.flaggedSegments).toEqual([]);
    expect(tl.stateIntervals).toEqual([
      { state: 'RUNNING', from: at('09:05'), to: at('09:31') },
      { state: 'STOPPED', from: at('09:31'), to: at('09:32') },
      { state: 'RUNNING', from: at('09:32'), to: null },
    ]);
    expect(tl.lastSeenAt).toEqual(at('10:07:20'));
  });

  it('brief fixture in random order with duplicates, 200 times: always 42 and the same intervals', () => {
    const events = briefFixture();
    const reference = buildTimeline(ctx('09:00', '10:10'), events, config);
    for (let i = 0; i < 200; i++) {
      const withDuplicates = shuffle([...events, ...events.filter(() => Math.random() < 0.3)]);
      const tl = buildTimeline(ctx('09:00', '10:10'), withDuplicates, config);
      expect(tl.partsCounted).toBe(42);
      expect(tl.stateIntervals).toEqual(reference.stateIntervals);
      expect(tl.segments).toEqual(reference.segments);
    }
  });

  it('reset: a lower reading counts the new value', () => {
    const tl = buildTimeline(
      ctx(),
      [...beats('09:00', '09:10'), count('09:00', 40), count('09:10', 2)],
      config,
    );
    expect(tl.segments[1]).toMatchObject({ verdict: 'reset', parts: 2 });
  });

  it('overflow is treated as a reset: 65534 → 3 counts 3', () => {
    const tl = buildTimeline(
      ctx(),
      [...beats('09:00', '09:01'), count('09:00', 65534), count('09:01', 3)],
      config,
    );
    expect(tl.segments[1]).toMatchObject({ verdict: 'reset', parts: 3 });
    expect(tl.partsCounted).toBe(3);
  });

  it('readings with quality != good are ignored for counting and listed: 24, 99 bad, 32 → +8', () => {
    const bad = count('09:05', 99, { quality: 'bad' });
    const tl = buildTimeline(
      ctx(),
      [...beats('09:00', '09:10'), count('09:00', 24), bad, count('09:10', 32)],
      config,
    );
    expect(tl.segments.map((s) => [s.verdict, s.parts])).toEqual([
      ['baseline', 0],
      ['counted', 8],
    ]);
    expect(tl.uncertainReadings).toMatchObject([
      { event_id: bad.event_id, value: 99, quality: 'bad' },
    ]);
  });

  it('a gap is counted and flagged; heartbeats in between mean no gap', () => {
    const withGap = buildTimeline(ctx(), [count('09:00', 10), count('09:05', 15)], config);
    expect(withGap.segments[1]).toMatchObject({
      verdict: 'counted',
      parts: 5,
      flags: ['gap'],
      max_hole_ms: 300_000,
    });
    expect(withGap.flaggedSegments).toHaveLength(1);
    expect(withGap.partsCounted).toBe(5);

    const noGap = buildTimeline(
      ctx(),
      [...beats('09:00', '09:05'), count('09:00', 10), count('09:05', 15)],
      config,
    );
    expect(noGap.segments[1]!.flags).toEqual([]);
  });

  it('the gap threshold is strict: 30 s of silence is not a gap, 31 s is', () => {
    const at30 = buildTimeline(
      ctx(),
      [count('09:00:00', 1), beat('09:00:30'), count('09:01:00', 2)],
      config,
    );
    expect(at30.segments[1]!.flags).toEqual([]);
    const at31 = buildTimeline(
      ctx(),
      [count('09:00:00', 1), beat('09:00:31'), count('09:01:00', 2)],
      config,
    );
    expect(at31.segments[1]!.flags).toEqual(['gap']);
  });

  it('an implausible increase is counted and flagged; off when max_parts_per_minute is null', () => {
    const events = [...beats('09:00', '09:05'), count('09:00', 32), count('09:05', 40032)];
    const on = buildTimeline(ctx(), events, { ...config, maxPartsPerMinute: 10 });
    expect(on.segments[1]).toMatchObject({
      verdict: 'counted',
      parts: 40000,
      flags: ['implausible'],
    });
    expect(on.partsCounted).toBe(40000);
    const off = buildTimeline(ctx(), events, config);
    expect(off.segments[1]!.flags).toEqual([]);
    // exactly at the limit is plausible
    const limit = buildTimeline(
      ctx(),
      [...beats('09:00', '09:05'), count('09:00', 0), count('09:05', 50)],
      {
        ...config,
        maxPartsPerMinute: 10,
      },
    );
    expect(limit.segments[1]!.flags).toEqual([]);
  });

  it('a repeated state value creates no new interval', () => {
    const tl = buildTimeline(
      ctx(),
      [
        state('09:00', 'RUNNING'),
        state('09:01', 'RUNNING'),
        state('09:02', 'IDLE'),
        state('09:03', 'IDLE'),
      ],
      config,
    );
    expect(tl.stateIntervals).toEqual([
      { state: 'RUNNING', from: at('09:00'), to: at('09:02') },
      { state: 'IDLE', from: at('09:02'), to: null },
    ]);
  });

  it('UNAVAILABLE is an ordinary, display-only state; a state reading with bad quality is not applied', () => {
    const tl = buildTimeline(
      ctx(),
      [
        state('09:00', 'RUNNING'),
        state('09:01', 'UNAVAILABLE'),
        state('09:02', 'STOPPED', { quality: 'uncertain' }),
      ],
      config,
    );
    expect(tl.stateIntervals.map((i) => i.state)).toEqual(['RUNNING', 'UNAVAILABLE']);
    expect(tl.uncertainReadings).toHaveLength(1);
  });

  it('baseline and initial state from before the range continue into it', () => {
    const baseline = count('08:55', 40);
    const initialState = state('08:30', 'RUNNING');
    const tl = buildTimeline(
      ctx('09:00', '10:00', { baseline, initialState, lastBefore: beat('08:59:58') }),
      [beat('09:00:05'), count('09:00:10', 42)],
      config,
    );
    expect(tl.segments).toMatchObject([{ verdict: 'counted', parts: 2, flags: [] }]);
    expect(tl.segments[0]!.from!.event_id).toBe(baseline.event_id);
    expect(tl.stateIntervals).toEqual([{ state: 'RUNNING', from: at('09:00'), to: null }]);
  });

  it('query 4: a gap that began before the range is seen; heartbeats up to `from` are no gap', () => {
    // last observation 08:59:00 (the baseline reading itself), silence, then heartbeats from 09:00:20
    const baseline = count('08:59:00', 10);
    const inRange = [
      beat('09:00:20'),
      beat('09:00:30'),
      beat('09:00:40'),
      beat('09:00:50'),
      count('09:01:00', 15),
    ];
    const seeded = buildTimeline(
      ctx('09:00', '10:00', { baseline, lastBefore: baseline }),
      inRange,
      config,
    );
    expect(seeded.segments).toMatchObject([
      { verdict: 'counted', parts: 5, flags: ['gap'], max_hole_ms: 80_000 },
    ]);
    // the same history read from earlier gives the same verdict
    const wider = buildTimeline(ctx('08:58', '10:00'), [baseline, ...inRange], config);
    expect(wider.segments[1]).toMatchObject({ parts: 5, flags: ['gap'], max_hole_ms: 80_000 });
    // without query 4 the silence would be measured from 09:00 only (20 s) and the gap missed
    const unseeded = buildTimeline(ctx('09:00', '10:00', { baseline }), inRange, config);
    expect(unseeded.segments[0]!.flags).toEqual([]);

    // heartbeats ran until 08:59:55: 25 s of silence across `from` is not a gap
    const steady = buildTimeline(
      ctx('09:00', '10:00', { baseline: count('08:58:00', 10), lastBefore: beat('08:59:55') }),
      [beat('09:00:05'), beat('09:00:15'), count('09:00:20', 12)],
      config,
    );
    expect(steady.segments).toMatchObject([{ parts: 2, flags: [], max_hole_ms: 10_000 }]);
  });

  it('QA P2-9: a gap wholly before `from` still flags the segment that spans it', () => {
    // baseline 08:00, silence until heartbeats from 08:50, range from 09:00, next reading 09:05
    const baseline = count('08:00', 10);
    const before = [beat('08:50'), beat('08:50:10'), beat('08:59:55')];
    const inRange = [beat('09:00:05'), count('09:05', 15)];
    const wider = buildTimeline(ctx('07:00', '10:00'), [baseline, ...before, ...inRange], config);
    expect(wider.segments[1]).toMatchObject({ parts: 5, flags: ['gap'], max_hole_ms: 50 * 60_000 });
    const narrow = buildTimeline(
      ctx('09:00', '10:00', {
        baseline,
        lastBefore: before.at(-1)!,
        holeBeforeFromMs: 50 * 60_000,
      }),
      inRange,
      config,
    );
    expect(narrow.segments).toEqual([wider.segments[1]]);
  });

  it('query 4 seeds lastSeenAt: a machine silent through the whole range was last seen before it', () => {
    const tl = buildTimeline(ctx('09:00', '10:00', { lastBefore: beat('08:41:30') }), [], config);
    expect(tl.lastSeenAt).toEqual(at('08:41:30'));
  });

  it('only events in [from, to) are read', () => {
    const tl = buildTimeline(
      ctx('09:00', '09:10'),
      [count('08:59', 1), count('09:00', 5), count('09:10', 9)],
      config,
    );
    expect(tl.segments.map((s) => s.to.value)).toEqual([5]);
  });

  it('flagged segments keep their counted parts (nothing here can change a count)', () => {
    const tl = buildTimeline(ctx(), [count('09:00', 10), count('09:05', 15), count('09:06', 2)], {
      ...config,
      maxPartsPerMinute: 1,
    });
    expect(tl.segments.slice(1).map((s) => [s.parts, s.flags])).toEqual([
      [5, ['gap']], // 5 parts in 5 min at 1/min is exactly the limit
      [2, ['gap', 'implausible']],
    ]);
    expect(tl.partsCounted).toBe(7);
  });

  it('clock anomaly: within one run the sequence goes up while observed_at goes down', () => {
    const tl = buildTimeline(
      ctx(),
      [beat('09:00:00', { seq: 1 }), beat('09:00:10', { seq: 2 }), beat('09:00:05', { seq: 3 })],
      config,
    );
    expect(tl.clockAnomalies).toMatchObject([
      { kind: 'clock_jumped_backwards', observed_at: at('09:00:05') },
    ]);
  });

  it('clock anomaly: a new run starts before the previous run ended; a clean restart is fine', () => {
    const overlapping = buildTimeline(
      ctx(),
      [
        beat('09:00', { run: 'gw:boot-1', seq: 1 }),
        beat('09:10', { run: 'gw:boot-1', seq: 2 }),
        beat('09:05', { run: 'gw:boot-2', seq: 1 }),
        beat('09:15', { run: 'gw:boot-2', seq: 2 }),
      ],
      config,
    );
    expect(overlapping.clockAnomalies).toMatchObject([
      { kind: 'overlapping_runs', adapter_instance_id: 'gw:boot-2' },
    ]);

    const clean = buildTimeline(
      ctx(),
      [
        beat('09:00', { run: 'gw:boot-1', seq: 1 }),
        beat('09:10', { run: 'gw:boot-1', seq: 2 }),
        beat('09:11', { run: 'gw:boot-2', seq: 1 }),
      ],
      config,
    );
    expect(clean.clockAnomalies).toEqual([]);
  });
});
