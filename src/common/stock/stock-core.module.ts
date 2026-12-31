import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { StockLot, TicketLeg } from '../../database/models/index.js';
import { StockLedgerService } from './stock-ledger.service.js';

@Module({
  imports: [SequelizeModule.forFeature([StockLot, TicketLeg])],
  providers: [StockLedgerService],
  exports: [StockLedgerService],
})
export class StockCoreModule {}
