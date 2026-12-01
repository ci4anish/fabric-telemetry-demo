import { FastifyAdapter } from '@nestjs/platform-fastify';

/** One adapter config for the app and the tests: a 2000-event ingest batch is well under 8 MB. */
export const createAdapter = () => new FastifyAdapter({ bodyLimit: 8 * 1024 * 1024 });
