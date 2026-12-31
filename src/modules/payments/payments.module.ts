import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { OrderCoreModule } from '../../common/orders/order-core.module.js';
import { PricingCoreModule } from '../../common/pricing/pricing-core.module.js';
import {
  Customer,
  ExchangeRate,
  Invoice,
  InvoiceLine,
  Order,
  Payment,
  Shipment,
  Tenant,
  User,
} from '../../database/models/index.js';
import { PaymentsController } from './controllers/payments.controller.js';
import { ExchangeRatesService } from './services/exchange-rates.service.js';
import { PaymentStore } from './services/payment-store.service.js';
import { PaymentsService } from './services/payments.service.js';

@Module({
  imports: [
    OrderCoreModule,
    PricingCoreModule,
    SequelizeModule.forFeature([
      Customer,
      ExchangeRate,
      Invoice,
      InvoiceLine,
      Order,
      Payment,
      Shipment,
      Tenant,
      User,
    ]),
  ],
  controllers: [PaymentsController],
  providers: [PaymentsService, PaymentStore, ExchangeRatesService],
})
export class PaymentsModule {}
