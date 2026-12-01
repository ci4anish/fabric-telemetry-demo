import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { ClockModule } from './clock.module';
import { DatabaseModule } from './db/database.module';
import { HealthController } from './health/health.controller';
import { IngestModule } from './ingest/ingest.module';
import { LiveModule } from './live/live.module';
import { SitesModule } from './sites/sites.module';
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
  ],
  controllers: [HealthController],
})
export class AppModule {}
