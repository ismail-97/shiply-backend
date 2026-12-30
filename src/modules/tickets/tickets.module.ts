import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import {
  Attachment,
  BaggageType,
  ExchangeRate,
  Flight,
  Tenant,
  Shipment,
  Ticket,
  TicketLeg,
  TicketLegBaggage,
  Traveler,
} from '../../database/models/index.js';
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
      Tenant,
      ExchangeRate,
    ]),
  ],
  controllers: [TicketsController],
  providers: [TicketsService, TicketLegsService, LegLoadService],
})
export class TicketsModule {}
