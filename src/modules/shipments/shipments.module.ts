import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { LegLimitService } from '../../common/travel/leg-limit.service.js';
import { PricingCoreModule } from '../../common/pricing/pricing-core.module.js';
import { LegGuardService } from '../../common/travel/leg-guard.service.js';
import { LegLoadService } from '../../common/travel/leg-load.service.js';
import {
  Category,
  Customer,
  CustomerAddress,
  CustomerPhone,
  ExchangeRate,
  Flight,
  Membership,
  Product,
  Shipment,
  ShipmentAssignee,
  ShipmentGoods,
  ShipmentItem,
  ShipmentStatusHistory,
  StockLot,
  Tenant,
  Ticket,
  TicketLeg,
  Traveler,
} from '../../database/models/index.js';
import { ShipmentsController } from './controllers/shipments.controller.js';
import { ShipmentAssigneesService } from './services/shipment-assignees.service.js';
import { ShipmentFilterLabelsService } from './services/shipment-filter-labels.service.js';
import { ShipmentGoodsService } from './services/shipment-goods.service.js';
import { ShipmentLegsService } from './services/shipment-legs.service.js';
import { ShipmentsService } from './services/shipments.service.js';

@Module({
  imports: [
    PricingCoreModule,
    SequelizeModule.forFeature([
      Shipment,
      ShipmentAssignee,
      Membership,
      ShipmentItem,
      ShipmentGoods,
      Product,
      StockLot,
      Tenant,
      ExchangeRate,
      ShipmentStatusHistory,
      Customer,
      CustomerAddress,
      CustomerPhone,
      Category,
      Ticket,
      TicketLeg,
      Flight,
      Traveler,
    ]),
  ],
  controllers: [ShipmentsController],
  providers: [
    ShipmentsService,
    ShipmentAssigneesService,
    ShipmentFilterLabelsService,
    ShipmentGoodsService,
    ShipmentLegsService,
    LegLoadService,
    LegGuardService,
    LegLimitService,
  ],
  exports: [ShipmentsService],
})
export class ShipmentsModule {}
