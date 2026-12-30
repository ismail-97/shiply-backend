import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { PricingCoreModule } from '../../common/pricing/pricing-core.module.js';
import {
  Cost,
  Customer,
  Invoice,
  Shipment,
  Tenant,
  TicketLeg,
} from '../../database/models/index.js';
import { ReportsController } from './controllers/reports.controller.js';
import { ReportsService } from './services/reports.service.js';

@Module({
  imports: [
    PricingCoreModule,
    SequelizeModule.forFeature([Tenant, TicketLeg, Shipment, Customer, Invoice, Cost]),
  ],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
