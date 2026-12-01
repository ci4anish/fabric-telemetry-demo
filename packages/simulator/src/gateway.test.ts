import { FakeClock, INGEST_STATUSES, type IngestResponse } from '@steelview/shared';
import { describe, expect, it } from 'vitest';
import type { ApiResult } from './api-client';
import { fakeSimClock } from './clock';
import { Gateway } from './gateway';
import { Scheduler } from './scheduler';

/** A fake server: records every batch and answers `accepted` for each event (or a given status). */
function fakeServer() {
  const batches: { at: string; events: Record<string, unknown>[] }[] = [];
  let nextStatus = 200;
  let pending: (() => void) | null = null;
  let hold = false;
  const send = async (events: unknown[]): Promise<ApiResult<IngestResponse>> => {
    batches.push({ at: clock.now().toISOString(), events: events as Record<string, unknown>[] });
    if (hold) await new Promise<void>((r) => (pending = r));
    const counts = Object.fromEntries(
      INGEST_STATUSES.map((s) => [s, 0]),
    ) as IngestResponse['counts'];
    counts.accepted = events.length;
    const status = nextStatus;
    nextStatus = 200;
    return {
      status,
      body: {
        results: events.map((_, index) => ({ index, event_id: null, status: 'accepted' as const })),
        counts,
      },
    };
  };
  const clock = new FakeClock('2026-03-02T09:00:00Z');
  return {
    clock,
    batches,
    send,
    failNext: (status: number) => (nextStatus = status),
    holdResponses: () => (hold = true),
    release: () => {
      hold = false;
      (pending as (() => void) | null)?.();
    },
  };
}

let ids = 0;
const newGateway = (srv: ReturnType<typeof fakeServer>) =>
  new Gateway({
    gatewayId: 'gw-01',
    siteId: 'run-test',
    clock: fakeSimClock(srv.clock),
    send: srv.send,
    newId: () => `id-${++ids}`,
  });

describe('Gateway (step 5.1)', () => {
  it('buffered events are replayed in full, in order, after the link is restored', async () => {
    const srv = fakeServer();
    const gw = newGateway(srv);
    gw.cutLink();
    const observed = [];
    for (let i = 0; i < 210; i++) {
      srv.clock.advance(10_000);
      observed.push(gw.heartbeat('cutter-01'));
      expect(await gw.flush()).toBeNull();
    }
    expect(srv.batches).toHaveLength(0);
    expect(gw.buffered).toBe(210);
    gw.restoreLink();
    srv.clock.advance(1000);
    const report = await gw.flush();
    expect(report).toMatchObject({ size: 210, counts: { accepted: 210 } });
    expect(srv.batches[0]!.events.map((e) => e.event_id)).toEqual(observed.map((e) => e.event_id));
    expect(gw.buffered).toBe(0);
  });

  it('restart gives a new adapter_instance_id and restarts source_sequence at 1', async () => {
    const srv = fakeServer();
    const gw = newGateway(srv);
    const before = gw.adapterInstanceId;
    expect([
      gw.heartbeat('m').source_sequence,
      gw.heartbeat('m').source_sequence,
      gw.heartbeat('m').source_sequence,
    ]).toEqual([1, 2, 3]);
    gw.restart();
    const after = gw.heartbeat('m');
    expect(after.source_sequence).toBe(1);
    expect(after.adapter_instance_id).not.toBe(before);
    expect(after.adapter_instance_id).toMatch(/^gw-01:boot-/);
  });

  it('never sends more than one batch per second, and never two at once', async () => {
    const srv = fakeServer();
    const gw = newGateway(srv);
    gw.heartbeat('m');
    await gw.flush();
    for (let i = 0; i < 10; i++) {
      gw.heartbeat('m');
      await gw.flush();
    }
    expect(srv.batches).toHaveLength(1);
    srv.clock.advance(999);
    await gw.flush();
    expect(srv.batches).toHaveLength(1);
    srv.clock.advance(1);
    await gw.flush();
    expect(srv.batches).toHaveLength(2);
    expect(srv.batches[1]!.events).toHaveLength(10);

    // a slow response: further flushes, even seconds later, wait for it
    srv.holdResponses();
    gw.heartbeat('m');
    srv.clock.advance(1000);
    const first = gw.flush();
    srv.clock.advance(5000);
    expect(await gw.flush()).toBeNull();
    srv.release();
    await first;
    expect(srv.batches).toHaveLength(3);
    const times = srv.batches.map((b) => Date.parse(b.at));
    for (let i = 1; i < times.length; i++)
      expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(1000);
  });

  it('a 5xx or a lost response keeps the batch; the resend carries the same events', async () => {
    const srv = fakeServer();
    const gw = newGateway(srv);
    const e = gw.count('m', 5);
    srv.failNext(503);
    expect((await gw.flush())!.counts).toBeNull();
    expect(gw.buffered).toBe(1);
    srv.clock.advance(1000);
    gw.loseNextResponseOnce();
    await gw.flush();
    expect(gw.buffered).toBe(1);
    srv.clock.advance(1000);
    await gw.flush();
    expect(gw.buffered).toBe(0);
    expect(srv.batches.map((b) => b.events[0]!.event_id)).toEqual([
      e.event_id,
      e.event_id,
      e.event_id,
    ]);
  });

  it('disturbances: duplicate burst resends the last batch, unknown signal and malformed events go out', async () => {
    const srv = fakeServer();
    const gw = newGateway(srv);
    gw.count('m', 1);
    gw.count('m', 2);
    await gw.flush();
    expect(gw.duplicateBurst()).toBe(2);
    gw.unknownSignal('m');
    gw.malformed('m');
    srv.clock.advance(1000);
    await gw.flush();
    const sent = srv.batches[1]!.events;
    expect(sent.slice(0, 2)).toEqual(srv.batches[0]!.events);
    expect(sent[2]).toMatchObject({ signal: 'spindle_temp' });
    expect(sent[3]).toMatchObject({ value: 'abc' });
  });
});

describe('Gateway: late delivery and full replay (PRD 10.4)', () => {
  it('a held-back observation goes out after later ones; replaySince re-sends everything since, each once', async () => {
    const srv = fakeServer();
    const gw = newGateway(srv);
    const running = gw.state('m', 'RUNNING'); // 09:00:00
    gw.holdBack(running);
    srv.clock.advance(1000);
    const stopped = gw.state('m', 'STOPPED'); // 09:00:01
    await gw.flush();
    gw.releaseHeldBack();
    srv.clock.advance(1000);
    await gw.flush();
    expect(srv.batches.map((b) => b.events.map((e) => e.event_id))).toEqual([
      [stopped.event_id],
      [running.event_id],
    ]);
    // running keeps its own stamps: observed first, sequence 1
    expect(running).toMatchObject({ source_sequence: 1, observed_at: '2026-03-02T09:00:00.000Z' });

    gw.cutLink();
    srv.clock.advance(1000);
    const buffered = gw.heartbeat('m'); // 09:00:03, never delivered yet
    gw.restoreLink();
    expect(gw.replaySince(new Date('2026-03-02T09:00:00Z'))).toBe(3);
    srv.clock.advance(1000);
    await gw.flush();
    expect(srv.batches[2]!.events.map((e) => e.event_id)).toEqual([
      running.event_id,
      stopped.event_id,
      buffered.event_id,
    ]);
    expect(gw.buffered).toBe(0);
  });
});

describe('Scheduler', () => {
  it('runs tasks in time order (ties in insertion order) and moves the fake clock to each', async () => {
    const clock = new FakeClock('2026-03-02T09:00:00Z');
    const s = new Scheduler(fakeSimClock(clock));
    const log: string[] = [];
    const mark = (l: string) => () =>
      void log.push(`${clock.now().toISOString().slice(11, 19)} ${l}`);
    s.at(new Date('2026-03-02T09:05:00Z'), mark('b'));
    s.every(
      60_000,
      new Date('2026-03-02T09:04:00Z'),
      new Date('2026-03-02T09:05:00Z'),
      mark('tick'),
    );
    s.at(new Date('2026-03-02T09:01:00Z'), mark('a'));
    await s.run();
    expect(log).toEqual(['09:01:00 a', '09:04:00 tick', '09:05:00 b', '09:05:00 tick']);
  });
});
