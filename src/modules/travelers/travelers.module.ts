import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { Traveler, TravelerPhone } from '../../database/models/index.js';
import { TravelersController } from './controllers/travelers.controller.js';
import { TravelersService } from './services/travelers.service.js';

@Module({
  imports: [SequelizeModule.forFeature([Traveler, TravelerPhone])],
  controllers: [TravelersController],
  providers: [TravelersService],
})
export class TravelersModule {}
