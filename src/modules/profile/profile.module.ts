import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { User } from '../../database/models/index.js';
import { ProfileController } from './controllers/profile.controller.js';
import { ProfileService } from './services/profile.service.js';

@Module({
  imports: [SequelizeModule.forFeature([User])],
  controllers: [ProfileController],
  providers: [ProfileService],
})
export class ProfileModule {}
