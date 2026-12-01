import { Module } from '@nestjs/common';
import { SitesModule } from '../sites/sites.module';
import { TelemetryRepository } from './telemetry.repository';
import { TimelineController } from './timeline.controller';
import { TimelineService } from './timeline.service';

@Module({
  imports: [SitesModule],
  controllers: [TimelineController],
  providers: [TelemetryRepository, TimelineService],
  exports: [TelemetryRepository, TimelineService],
})
export class TelemetryModule {}
