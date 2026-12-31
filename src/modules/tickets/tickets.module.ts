import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import {
  Attachment,
  BaggageType,
  ExchangeRate,
  Flight,
  Tenant,
  Shipment,
  StockLot,
  Ticket,
  TicketLeg,
  TicketLegBaggage,
  Traveler,
} from '../../database/models/index.js';
import { LegGuardService } from '../../common/travel/leg-guard.service.js';
import { LegLoadService } from '../../common/travel/leg-load.service.js';
import { TicketsController } from './controllers/tickets.controller.js';
import { TicketLegsService } from './services/ticket-legs.service.js';
import { TicketsService } from './services/tickets.service.js';

@Module({
  imports: [
    SequelizeModule.forFeature([
      Attachment,
      Ticket,
      TicketLeg,
      TicketLegBaggage,
      Flight,
      Traveler,
      BaggageType,
      Shipment,
      StockLot,
      Tenant,
      ExchangeRate,
    ]),
  ],
  controllers: [TicketsController],
  providers: [TicketsService, TicketLegsService, LegLoadService, LegGuardService],
})
export class TicketsModule {}
