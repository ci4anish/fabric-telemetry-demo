import { Module } from '@nestjs/common';
import { LIVE_TICK_MS_DEFAULT } from '@steelview/shared';
import { JobsModule } from '../jobs/jobs.module';
import { ProductionModule } from '../production/production.module';
import { SitesModule } from '../sites/sites.module';
import { TelemetryModule } from '../telemetry/telemetry.module';
import { LiveController } from './live.controller';
import { LIVE_TICK_MS, LiveService } from './live.service';

@Module({
  imports: [SitesModule, JobsModule, TelemetryModule, ProductionModule],
  controllers: [LiveController],
  providers: [
    LiveService,
    // LIVE_TICK_MS=0 disables the automatic ticker (tests drive tick() themselves)
    {
      provide: LIVE_TICK_MS,
      useFactory: () => Number(process.env.LIVE_TICK_MS ?? LIVE_TICK_MS_DEFAULT),
    },
  ],
  exports: [LiveService],
})
export class LiveModule {}
