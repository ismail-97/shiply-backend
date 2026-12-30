import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import {
  Attachment,
  Payment,
  Shipment,
  Ticket,
  TicketLeg,
  Traveler,
  User,
} from '../../database/models/index.js';
import { ShipmentsModule } from '../shipments/shipments.module.js';
import { AttachmentsController } from './controllers/attachments.controller.js';
import { PortalFilesController } from './controllers/portal-files.controller.js';
import { AttachmentsService } from './services/attachments.service.js';

@Module({
  imports: [
    ShipmentsModule,
    SequelizeModule.forFeature([Attachment, Shipment, Ticket, TicketLeg, Traveler, Payment, User]),
  ],
  controllers: [AttachmentsController, PortalFilesController],
  providers: [AttachmentsService],
})
export class AttachmentsModule {}
