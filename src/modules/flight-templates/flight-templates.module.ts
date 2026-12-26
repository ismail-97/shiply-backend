import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { Airline, FlightTemplate } from '../../database/models/index.js';
import { FlightTemplatesController } from './controllers/flight-templates.controller.js';
import { FlightTemplatesService } from './services/flight-templates.service.js';

@Module({
  imports: [SequelizeModule.forFeature([Airline, FlightTemplate])],
  controllers: [FlightTemplatesController],
  providers: [FlightTemplatesService],
})
export class FlightTemplatesModule {}
