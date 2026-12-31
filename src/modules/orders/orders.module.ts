import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { OrderCoreModule } from '../../common/orders/order-core.module.js';
import { StockCoreModule } from '../../common/stock/stock-core.module.js';
import {
  Customer,
  Order,
  OrderLine,
  OrderReturn,
  StockLoss,
  User,
} from '../../database/models/index.js';
import { OrdersController } from './controllers/orders.controller.js';
import { OrdersService } from './services/orders.service.js';

@Module({
  imports: [
    OrderCoreModule,
    StockCoreModule,
    SequelizeModule.forFeature([Customer, Order, OrderLine, OrderReturn, StockLoss, User]),
  ],
  controllers: [OrdersController],
  providers: [OrdersService],
})
export class OrdersModule {}
