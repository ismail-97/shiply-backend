import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import {
  Attachment,
  Payment,
  Shipment,
  Ticket,
  Traveler,
  User,
} from '../../database/models/index.js';
import { AttachmentsController } from './controllers/attachments.controller.js';
import { PortalFilesController } from './controllers/portal-files.controller.js';
import { AttachmentsService } from './services/attachments.service.js';

@Module({
  imports: [SequelizeModule.forFeature([Attachment, Shipment, Ticket, Traveler, Payment, User])],
  controllers: [AttachmentsController, PortalFilesController],
  providers: [AttachmentsService],
})
export class AttachmentsModule {}
