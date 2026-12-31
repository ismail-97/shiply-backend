import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { Order, OrderLine, OrderReturn, Payment } from '../../database/models/index.js';
import { OrderLedgerService } from './order-ledger.service.js';

@Module({
  imports: [SequelizeModule.forFeature([Order, OrderLine, OrderReturn, Payment])],
  providers: [OrderLedgerService],
  exports: [OrderLedgerService],
})
export class OrderCoreModule {}
