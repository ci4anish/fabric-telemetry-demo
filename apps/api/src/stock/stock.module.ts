import { Module } from '@nestjs/common';
import { SitesModule } from '../sites/sites.module';
import { StockCommandRunner } from './run-stock-command';
import { StockController } from './stock.controller';
import { StockRepository } from './stock.repository';
import { StockService } from './stock.service';

@Module({
  imports: [SitesModule],
  controllers: [StockController],
  providers: [StockRepository, StockCommandRunner, StockService],
  exports: [StockRepository, StockService],
})
export class StockModule {}
