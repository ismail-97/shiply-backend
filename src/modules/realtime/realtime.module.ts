import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { Shipment } from '../../database/models/index.js';
import { AuthModule } from '../auth/auth.module.js';
import { RealtimeGateway } from './realtime.gateway.js';

@Module({
  imports: [AuthModule, SequelizeModule.forFeature([Shipment])],
  providers: [RealtimeGateway],
})
export class RealtimeModule {}
