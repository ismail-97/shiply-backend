import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { Country } from '../../database/models/index.js';
import { CountriesController } from './controllers/countries.controller.js';
import { CountriesService } from './services/countries.service.js';

@Module({
  imports: [SequelizeModule.forFeature([Country])],
  controllers: [CountriesController],
  providers: [CountriesService],
})
export class CountriesModule {}
