import { Module } from '@nestjs/common';
import { SitesModule } from '../sites/sites.module';
import { MachineStatusController } from './machine-status.controller';
import { MachineStatusService } from './machine-status.service';
import { TelemetryRepository } from './telemetry.repository';
import { TimelineController } from './timeline.controller';
import { TimelineService } from './timeline.service';

@Module({
  imports: [SitesModule],
  controllers: [TimelineController, MachineStatusController],
  providers: [TelemetryRepository, TimelineService, MachineStatusService],
  exports: [TelemetryRepository, TimelineService, MachineStatusService],
})
export class TelemetryModule {}
