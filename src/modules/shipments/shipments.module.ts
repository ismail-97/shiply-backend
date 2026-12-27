import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { LegLimitService } from '../../common/travel/leg-limit.service.js';
import { PricingCoreModule } from '../../common/pricing/pricing-core.module.js';
import { LegLoadService } from '../../common/travel/leg-load.service.js';
import {
  Category,
  Customer,
  CustomerAddress,
  CustomerPhone,
  Flight,
  Invoice,
  Membership,
  Shipment,
  ShipmentAssignee,
  ShipmentItem,
  ShipmentStatusHistory,
  Ticket,
  TicketLeg,
  Traveler,
} from '../../database/models/index.js';
import { ShipmentsController } from './controllers/shipments.controller.js';
import { ShipmentAssigneesService } from './services/shipment-assignees.service.js';
import { ShipmentFilterLabelsService } from './services/shipment-filter-labels.service.js';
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
      ShipmentStatusHistory,
      Customer,
      CustomerAddress,
      CustomerPhone,
      Invoice,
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
    ShipmentLegsService,
    LegLoadService,
    LegLimitService,
  ],
  exports: [ShipmentsService],
})
export class ShipmentsModule {}
