import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ClockModule } from './clock.module';
import { DatabaseModule } from './db/database.module';
import { HealthController } from './health/health.controller';
import { PgErrorFilter } from './http/pg-error.filter';
import { IngestModule } from './ingest/ingest.module';
import { JobsModule } from './jobs/jobs.module';
import { LiveModule } from './live/live.module';
import { ProductionModule } from './production/production.module';
import { SessionsModule } from './sessions/sessions.module';
import { SitesModule } from './sites/sites.module';
import { StockModule } from './stock/stock.module';
import { TelemetryModule } from './telemetry/telemetry.module';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    ClockModule,
    DatabaseModule,
    LiveModule,
    SitesModule,
    IngestModule,
    TelemetryModule,
    JobsModule,
    SessionsModule,
    ProductionModule,
    StockModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_FILTER, useClass: PgErrorFilter }],
})
export class AppModule {}
