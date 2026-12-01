import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { SessionsModule } from '../sessions/sessions.module';
import { SitesModule } from '../sites/sites.module';
import { TelemetryModule } from '../telemetry/telemetry.module';
import { ConfirmationsService } from './confirmations.service';
import { ProductionController } from './production.controller';
import { ProductionService } from './production.service';
import { ProgressController } from './progress.controller';

@Module({
  imports: [SitesModule, JobsModule, SessionsModule, TelemetryModule],
  controllers: [ProductionController, ProgressController],
  providers: [ProductionService, ConfirmationsService],
  exports: [ProductionService, ConfirmationsService],
})
export class ProductionModule {}
