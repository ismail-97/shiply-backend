import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import {
  Customer,
  Flight,
  Invoice,
  InvoiceLine,
  Payment,
  PriceList,
  PriceListItem,
  PriceListVersion,
  Product,
  ShipmentGoods,
  ShipmentItem,
  Tenant,
  TicketLeg,
} from '../../database/models/index.js';
import { QuoteService } from './quote.service.js';

@Module({
  imports: [
    SequelizeModule.forFeature([
      Customer,
      Flight,
      Invoice,
      InvoiceLine,
      Payment,
      PriceList,
      PriceListItem,
      PriceListVersion,
      Product,
      ShipmentGoods,
      ShipmentItem,
      Tenant,
      TicketLeg,
    ]),
  ],
  providers: [QuoteService],
  exports: [QuoteService],
})
export class PricingCoreModule {}
