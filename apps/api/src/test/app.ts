import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { FakeClock } from '@steelview/shared';
import { AppModule } from '../app.module';
import { createAdapter } from '../http/adapter';
import { CLOCK } from '../clock';
import { LIVE_TICK_MS } from '../live/live.service';
import { serveWeb } from '../static';

export interface TestApp {
  app: NestFastifyApplication;
  clock: FakeClock;
  close(): Promise<void>;
}

/**
 * The real app module against the test database, with the clock swapped for a FakeClock. The live
 * ticker is off unless `liveTickMs` is given: tests call LiveService.tick() themselves.
 */
export async function createTestApp(
  start: Date | string = '2026-03-02T08:00:00Z',
  opts: { liveTickMs?: number; webDist?: string } = {},
): Promise<TestApp> {
  const clock = new FakeClock(start);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CLOCK)
    .useValue(clock)
    .overrideProvider(LIVE_TICK_MS)
    .useValue(opts.liveTickMs ?? 0)
    .compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(createAdapter());
  if (opts.webDist) await serveWeb(app, opts.webDist);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return { app, clock, close: () => app.close() };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test bodies are asserted field by field
export interface ApiResponse<T = any> {
  status: number;
  body: T;
}

/** Thin JSON client over Fastify's inject (no network), for integration tests. */
export function api(t: TestApp) {
  const call = async (
    method: 'GET' | 'POST',
    url: string,
    payload?: unknown,
    headers?: Record<string, string>,
  ): Promise<ApiResponse> => {
    const res = await t.app.inject({ method, url, payload: payload as object, headers });
    return { status: res.statusCode, body: res.body ? res.json() : undefined };
  };
  return {
    get: (url: string) => call('GET', url),
    post: (url: string, payload?: unknown, headers?: Record<string, string>) =>
      call('POST', url, payload ?? {}, headers),
  };
}
