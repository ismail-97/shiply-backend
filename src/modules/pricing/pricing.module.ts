import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { PricingCoreModule } from '../../common/pricing/pricing-core.module.js';
import {
  Category,
  Customer,
  PriceList,
  PriceListItem,
  PriceListVersion,
  Shipment,
} from '../../database/models/index.js';
import { PriceListsController } from './controllers/price-lists.controller.js';
import { ShipmentPricingController } from './controllers/shipment-pricing.controller.js';
import { PriceListsService } from './services/price-lists.service.js';
import { ShipmentPricingService } from './services/shipment-pricing.service.js';

@Module({
  imports: [
    PricingCoreModule,
    SequelizeModule.forFeature([
      Category,
      Customer,
      PriceList,
      PriceListItem,
      PriceListVersion,
      Shipment,
    ]),
  ],
  controllers: [PriceListsController, ShipmentPricingController],
  providers: [PriceListsService, ShipmentPricingService],
})
export class PricingModule {}
