import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { PricingCoreModule } from '../../common/pricing/pricing-core.module.js';
import {
  Customer,
  ExchangeRate,
  Invoice,
  InvoiceLine,
  Payment,
  Shipment,
  Tenant,
  User,
} from '../../database/models/index.js';
import { PaymentsController } from './controllers/payments.controller.js';
import { ExchangeRatesService } from './services/exchange-rates.service.js';
import { PaymentsService } from './services/payments.service.js';

@Module({
  imports: [
    PricingCoreModule,
    SequelizeModule.forFeature([
      Customer,
      ExchangeRate,
      Invoice,
      InvoiceLine,
      Payment,
      Shipment,
      Tenant,
      User,
    ]),
  ],
  controllers: [PaymentsController],
  providers: [PaymentsService, ExchangeRatesService],
})
export class PaymentsModule {}
