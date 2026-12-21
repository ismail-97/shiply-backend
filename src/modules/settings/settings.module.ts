import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { AuthModule } from '../auth/auth.module.js';
import { Tenant } from '../../database/models/index.js';
import { SettingsController } from './controllers/settings.controller.js';
import { SettingsService } from './services/settings.service.js';

@Module({
  imports: [SequelizeModule.forFeature([Tenant]), AuthModule],
  controllers: [SettingsController],
  providers: [SettingsService],
})
export class SettingsModule {}
