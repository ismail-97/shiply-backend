import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import {
  ChatMessage,
  ChatRead,
  Membership,
  Shipment,
  Ticket,
  User,
} from '../../database/models/index.js';
import { ChatController } from './controllers/chat.controller.js';
import { ChatService } from './services/chat.service.js';

@Module({
  imports: [
    SequelizeModule.forFeature([ChatMessage, ChatRead, Membership, Shipment, Ticket, User]),
  ],
  controllers: [ChatController],
  providers: [ChatService],
})
export class ChatModule {}
