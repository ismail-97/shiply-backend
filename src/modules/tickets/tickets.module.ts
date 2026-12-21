import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import {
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
import { FlightLimitService } from '../../common/travel/flight-limit.service.js';
import { LegLoadService } from '../../common/travel/leg-load.service.js';
import { TicketsController } from './controllers/tickets.controller.js';
import { TicketLegsService } from './services/ticket-legs.service.js';
import { TicketsService } from './services/tickets.service.js';

@Module({
  imports: [
    SequelizeModule.forFeature([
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
  providers: [TicketsService, TicketLegsService, LegLoadService, FlightLimitService],
})
export class TicketsModule {}
