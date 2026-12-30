import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { PricingCoreModule } from '../../common/pricing/pricing-core.module.js';
import { Shipment } from '../../database/models/index.js';
import { FlightsModule } from '../flights/flights.module.js';
import { DashboardController } from './controllers/dashboard.controller.js';
import { DashboardService } from './services/dashboard.service.js';

@Module({
  imports: [FlightsModule, PricingCoreModule, SequelizeModule.forFeature([Shipment])],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
