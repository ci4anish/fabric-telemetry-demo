import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import { createAdapter } from './http/adapter';
import { loadConfig } from './config';
import { installProcessGuards } from './process-guards';
import { serveWeb } from './static';

async function bootstrap(): Promise<void> {
  installProcessGuards();
  const config = loadConfig();
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, createAdapter());
  app.enableShutdownHooks();
  await serveWeb(app, config.webDist);
  await app.listen(config.port, '0.0.0.0');
}

void bootstrap();
