import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { FakeClock } from '@steelview/shared';
import { AppModule } from '../app.module';
import { CLOCK } from '../clock';

export interface TestApp {
  app: NestFastifyApplication;
  clock: FakeClock;
  close(): Promise<void>;
}

/** The real app module against the test database, with the clock swapped for a FakeClock. */
export async function createTestApp(
  start: Date | string = '2026-03-02T08:00:00Z',
): Promise<TestApp> {
  const clock = new FakeClock(start);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CLOCK)
    .useValue(clock)
    .compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return { app, clock, close: () => app.close() };
}
