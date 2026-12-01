import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installProcessGuards } from '../process-guards';
import { api, createTestApp, type TestApp } from '../test/app';
import { counter, ingest, newSite } from '../test/fixtures';
import { sseClient } from '../test/sse';
import { LiveService } from './live.service';

describe('QA P1-1: a failing tick never rejects and the stream recovers', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  let live: LiveService;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T09:00:00Z');
    await t.app.listen(0, '127.0.0.1');
    http = api(t);
    live = t.app.get(LiveService);
  });
  afterAll(() => t.close());

  it('a DB error in one tick is logged, the last state is kept, the next tick pushes again', async () => {
    const site = await newSite(http);
    const sse = await sseClient(`${await t.app.getUrl()}/v1/sites/${site}/stream`);
    await sse.next('snapshot');
    const spy = vi
      .spyOn(live, 'computeRows')
      .mockRejectedValueOnce(new Error('connection terminated unexpectedly'));
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await expect(live.tick()).resolves.toBeUndefined();
    expect(live.failures.get(site)).toBe(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('connection terminated unexpectedly'));
    log.mockRestore();
    spy.mockRestore();

    t.clock.set('2026-03-02T09:00:05Z');
    await ingest(http, [counter(site, '2026-03-02T09:00:05Z', 3, 1)]);
    const mark = sse.events.length;
    await live.tick();
    const changes = await sse.next('changes', 5000, () => true, mark);
    expect(changes.data.rows['machine:cutter-01']).toMatchObject({ freshness: 'LIVE' });
    await sse.close();
  });

  it('the process guard logs an unhandled rejection instead of letting Node exit', async () => {
    const error = vi.fn();
    const uninstall = installProcessGuards({ error } as unknown as Logger);
    process.emit('unhandledRejection', new Error('stray'), Promise.resolve());
    expect(error).toHaveBeenCalledWith(expect.stringContaining('stray'));
    uninstall();
  });
});
