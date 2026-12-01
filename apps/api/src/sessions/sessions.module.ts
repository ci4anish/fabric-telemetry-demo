import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { SitesModule } from '../sites/sites.module';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

@Module({
  imports: [SitesModule, JobsModule],
  controllers: [SessionsController],
  providers: [SessionsService],
  exports: [SessionsService],
})
export class SessionsModule {}
