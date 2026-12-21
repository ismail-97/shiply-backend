import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import {
  Customer,
  CustomerAddress,
  CustomerPhone,
  Invitation,
  Membership,
} from '../../database/models/index.js';
import { TeamModule } from '../team/team.module.js';
import { CustomersController } from './controllers/customers.controller.js';
import { CustomersService } from './services/customers.service.js';

@Module({
  imports: [
    SequelizeModule.forFeature([Customer, CustomerPhone, CustomerAddress, Membership, Invitation]),
    TeamModule,
  ],
  controllers: [CustomersController],
  providers: [CustomersService],
})
export class CustomersModule {}
