import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { fileUrlQuerySchema, type FileUrlQuery } from '../../storage/schemas/file-url.schemas.js';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Principal } from '../../auth/auth.types.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import {
  createChatFileSchema,
  createMessageSchema,
  importMessagesSchema,
  listMessagesQuerySchema,
  setReplySchema,
  unreadQuerySchema,
  type CreateChatFileDto,
  type CreateMessageDto,
  type ImportMessagesDto,
  type ListMessagesQuery,
  type SetReplyDto,
  type UnreadQuery,
} from '../schemas/chat.schemas.js';
import { ChatFilesService } from '../services/chat-files.service.js';
import { ChatService } from '../services/chat.service.js';

@Controller()
export class ChatController {
  constructor(
    private readonly service: ChatService,
    private readonly files: ChatFilesService,
  ) {}

  @Can(AccessPolicy, 'operate')
  @Get('shipments/:id/messages')
  listShipment(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Query({ schema: listMessagesQuerySchema }) query: ListMessagesQuery,
  ) {
    return this.service.list(user, { targetType: 'shipment', targetId: id }, query);
  }

  @Can(AccessPolicy, 'operate')
  @Post('shipments/:id/messages')
  postShipment(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: createMessageSchema }) dto: CreateMessageDto,
  ) {
    return this.service.post(user, { targetType: 'shipment', targetId: id }, dto);
  }

  @Can(AccessPolicy, 'operate')
  @Post('shipments/:id/messages/files')
  createShipmentFile(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: createChatFileSchema }) dto: CreateChatFileDto,
  ) {
    return this.service.createFile(user, { targetType: 'shipment', targetId: id }, dto);
  }

  @Can(AccessPolicy, 'operate')
  @Post('shipments/:id/messages/read')
  @HttpCode(204)
  readShipment(@CurrentUser() user: Principal, @Param('id', { schema: idParamSchema }) id: string) {
    return this.service.markRead(user, { targetType: 'shipment', targetId: id });
  }

  @Can(AccessPolicy, 'operate')
  @Get('tickets/:id/messages')
  listTicket(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Query({ schema: listMessagesQuerySchema }) query: ListMessagesQuery,
  ) {
    return this.service.list(user, { targetType: 'ticket', targetId: id }, query);
  }

  @Can(AccessPolicy, 'operate')
  @Post('tickets/:id/messages')
  postTicket(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: createMessageSchema }) dto: CreateMessageDto,
  ) {
    return this.service.post(user, { targetType: 'ticket', targetId: id }, dto);
  }

  @Can(AccessPolicy, 'operate')
  @Post('tickets/:id/messages/files')
  createTicketFile(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: createChatFileSchema }) dto: CreateChatFileDto,
  ) {
    return this.service.createFile(user, { targetType: 'ticket', targetId: id }, dto);
  }

  @Can(AccessPolicy, 'operate')
  @Post('tickets/:id/messages/read')
  @HttpCode(204)
  readTicket(@CurrentUser() user: Principal, @Param('id', { schema: idParamSchema }) id: string) {
    return this.service.markRead(user, { targetType: 'ticket', targetId: id });
  }

  // Names and times come from the caller, so this is not for everyone who can chat.
  @Can(AccessPolicy, 'viewMoney')
  @Post('tickets/:id/messages/import')
  importTicket(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: importMessagesSchema }) dto: ImportMessagesDto,
  ) {
    return this.service.importMessages(user, { targetType: 'ticket', targetId: id }, dto.messages);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('shipments/:id/messages/import')
  importShipment(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: importMessagesSchema }) dto: ImportMessagesDto,
  ) {
    return this.service.importMessages(
      user,
      { targetType: 'shipment', targetId: id },
      dto.messages,
    );
  }

  // Like the import, this sets what the chat says happened, so it is for owners and admins.
  @Can(AccessPolicy, 'viewMoney')
  @Patch('tickets/:id/messages/:messageId/reply')
  setTicketReply(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Param('messageId', { schema: idParamSchema }) messageId: string,
    @Body({ schema: setReplySchema }) dto: SetReplyDto,
  ) {
    const chat = { targetType: 'ticket', targetId: id } as const;
    return this.service.setReply(user, chat, messageId, dto);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Patch('shipments/:id/messages/:messageId/reply')
  setShipmentReply(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Param('messageId', { schema: idParamSchema }) messageId: string,
    @Body({ schema: setReplySchema }) dto: SetReplyDto,
  ) {
    const chat = { targetType: 'shipment', targetId: id } as const;
    return this.service.setReply(user, chat, messageId, dto);
  }

  @Can(AccessPolicy, 'operate')
  @Get('chat-files/:id/url')
  fileUrl(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Query({ schema: fileUrlQuerySchema }) query: FileUrlQuery,
  ) {
    return this.files.url(user, id, query.inline);
  }

  @Can(AccessPolicy, 'operate')
  @Get('unread-messages')
  unread(@CurrentUser() user: Principal, @Query({ schema: unreadQuerySchema }) query: UnreadQuery) {
    return this.service.unread(user, query.targetType, query.ids);
  }
}
