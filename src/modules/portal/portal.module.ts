import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { PricingCoreModule } from '../../common/pricing/pricing-core.module.js';
import {
  Flight,
  Shipment,
  Product,
  ShipmentGoods,
  ShipmentItem,
  ShipmentStatusHistory,
  TicketLeg,
} from '../../database/models/index.js';
import { PortalController } from './controllers/portal.controller.js';
import { PortalService } from './services/portal.service.js';

@Module({
  imports: [
    PricingCoreModule,
    SequelizeModule.forFeature([
      Shipment,
      ShipmentGoods,
      Product,
      ShipmentItem,
      ShipmentStatusHistory,
      Flight,
      TicketLeg,
    ]),
  ],
  controllers: [PortalController],
  providers: [PortalService],
})
export class PortalModule {}
