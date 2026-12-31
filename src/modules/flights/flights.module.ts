import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import {
  Airline,
  Flight,
  Shipment,
  StockLot,
  Ticket,
  TicketLeg,
} from '../../database/models/index.js';
import { LegGuardService } from '../../common/travel/leg-guard.service.js';
import { LegLoadService } from '../../common/travel/leg-load.service.js';
import { FlightsController } from './controllers/flights.controller.js';
import { FlightsService } from './services/flights.service.js';

@Module({
  imports: [SequelizeModule.forFeature([Flight, Airline, Ticket, TicketLeg, Shipment, StockLot])],
  controllers: [FlightsController],
  providers: [FlightsService, LegLoadService, LegGuardService],
  exports: [FlightsService],
})
export class FlightsModule {}
