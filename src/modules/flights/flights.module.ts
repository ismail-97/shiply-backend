import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { Airline, Flight, Shipment, TicketLeg } from '../../database/models/index.js';
import { LegLoadService } from '../../common/travel/leg-load.service.js';
import { FlightsController } from './controllers/flights.controller.js';
import { FlightsService } from './services/flights.service.js';

@Module({
  imports: [SequelizeModule.forFeature([Flight, Airline, TicketLeg, Shipment])],
  controllers: [FlightsController],
  providers: [FlightsService, LegLoadService],
  exports: [FlightsService],
})
export class FlightsModule {}
