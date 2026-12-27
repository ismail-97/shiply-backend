import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import {
  ChatFile,
  ChatMessage,
  ChatRead,
  Membership,
  Shipment,
  ShipmentAssignee,
  Ticket,
  User,
} from '../../database/models/index.js';
import { ChatController } from './controllers/chat.controller.js';
import { ChatFilesService } from './services/chat-files.service.js';
import { ChatService } from './services/chat.service.js';

@Module({
  imports: [
    SequelizeModule.forFeature([
      ChatFile,
      ChatMessage,
      ChatRead,
      Membership,
      Shipment,
      ShipmentAssignee,
      Ticket,
      User,
    ]),
  ],
  controllers: [ChatController],
  providers: [ChatService, ChatFilesService],
})
export class ChatModule {}
