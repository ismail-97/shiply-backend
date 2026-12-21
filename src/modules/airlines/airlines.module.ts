import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { Airline } from '../../database/models/index.js';
import { AirlinesController } from './controllers/airlines.controller.js';
import { AirlinesService } from './services/airlines.service.js';

@Module({
  imports: [SequelizeModule.forFeature([Airline])],
  controllers: [AirlinesController],
  providers: [AirlinesService],
})
export class AirlinesModule {}
