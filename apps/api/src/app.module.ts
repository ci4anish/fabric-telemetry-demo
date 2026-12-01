import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { ClockModule } from './clock.module';
import { DatabaseModule } from './db/database.module';
import { HealthController } from './health/health.controller';
import { LiveModule } from './live/live.module';

@Module({
  imports: [ScheduleModule.forRoot(), ClockModule, DatabaseModule, LiveModule],
  controllers: [HealthController],
})
export class AppModule {}
