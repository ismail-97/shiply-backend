import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { Cost, ExchangeRate, Shipment, Tenant, Ticket, User } from '../../database/models/index.js';
import { CostsController } from './controllers/costs.controller.js';
import { CostsService } from './services/costs.service.js';

@Module({
  imports: [SequelizeModule.forFeature([Cost, Ticket, Shipment, Tenant, ExchangeRate, User])],
  controllers: [CostsController],
  providers: [CostsService],
})
export class CostsModule {}
