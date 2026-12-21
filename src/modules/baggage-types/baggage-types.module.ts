import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { BaggageType } from '../../database/models/index.js';
import { BaggageTypesController } from './controllers/baggage-types.controller.js';
import { BaggageTypesService } from './services/baggage-types.service.js';

@Module({
  imports: [SequelizeModule.forFeature([BaggageType])],
  controllers: [BaggageTypesController],
  providers: [BaggageTypesService],
})
export class BaggageTypesModule {}
