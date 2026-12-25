import { Module } from '@nestjs/common';
import { FlightsModule } from '../flights/flights.module.js';
import { DashboardController } from './controllers/dashboard.controller.js';
import { DashboardService } from './services/dashboard.service.js';

@Module({
  imports: [FlightsModule],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
