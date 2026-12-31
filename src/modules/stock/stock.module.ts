import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { PricingCoreModule } from '../../common/pricing/pricing-core.module.js';
import { StockCoreModule } from '../../common/stock/stock-core.module.js';
import { LegGuardService } from '../../common/travel/leg-guard.service.js';
import {
  Cost,
  ExchangeRate,
  Flight,
  Product,
  Shipment,
  ShipmentGoods,
  ShipmentItem,
  StockLoss,
  StockLot,
  Tenant,
  Ticket,
  TicketLeg,
  User,
} from '../../database/models/index.js';
import { StockController } from './controllers/stock.controller.js';
import { GoodsToStockService } from './services/goods-to-stock.service.js';
import { StockService } from './services/stock.service.js';

@Module({
  imports: [
    PricingCoreModule,
    StockCoreModule,
    SequelizeModule.forFeature([
      StockLot,
      StockLoss,
      Product,
      Ticket,
      TicketLeg,
      Flight,
      Tenant,
      ExchangeRate,
      User,
      Cost,
      Shipment,
      ShipmentGoods,
      ShipmentItem,
    ]),
  ],
  controllers: [StockController],
  providers: [StockService, GoodsToStockService, LegGuardService],
})
export class StockModule {}
