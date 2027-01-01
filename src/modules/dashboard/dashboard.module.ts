import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { OrderCoreModule } from '../../common/orders/order-core.module.js';
import { PricingCoreModule } from '../../common/pricing/pricing-core.module.js';
import { StockCoreModule } from '../../common/stock/stock-core.module.js';
import { Order, Shipment } from '../../database/models/index.js';
import { FlightsModule } from '../flights/flights.module.js';
import { DashboardController } from './controllers/dashboard.controller.js';
import { DashboardService } from './services/dashboard.service.js';

@Module({
  imports: [
    FlightsModule,
    PricingCoreModule,
    SequelizeModule.forFeature([Order, Shipment]),
    OrderCoreModule,
    StockCoreModule,
  ],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
