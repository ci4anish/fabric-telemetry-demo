import { Module } from '@nestjs/common';
import { ClockModule } from './clock.module';
import { DatabaseModule } from './db/database.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [ClockModule, DatabaseModule],
  controllers: [HealthController],
})
export class AppModule {}
