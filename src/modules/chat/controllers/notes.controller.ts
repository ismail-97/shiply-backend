import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Principal } from '../../auth/auth.types.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import type { ChatTarget } from '../../../database/models/index.js';
import { listMessagesQuerySchema, type ListMessagesQuery } from '../schemas/chat.schemas.js';
import {
  createNoteSchema,
  moveMessageSchema,
  type CreateNoteDto,
  type MoveMessageDto,
} from '../schemas/notes.schemas.js';
import { NotesService } from '../services/notes.service.js';

/** The same routes for shipments and tickets. */
abstract class NotesRoutes {
  protected abstract readonly targetType: ChatTarget;

  constructor(protected readonly service: NotesService) {}

  private chat(targetId: string) {
    return { targetType: this.targetType, targetId };
  }

  @Can(AccessPolicy, 'operate')
  @Get()
  list(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Query({ schema: listMessagesQuerySchema }) query: ListMessagesQuery,
  ) {
    return this.service.list(user, this.chat(id), query);
  }

  @Can(AccessPolicy, 'operate')
  @Post()
  add(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: createNoteSchema }) dto: CreateNoteDto,
  ) {
    return this.service.add(user, this.chat(id), dto.body);
  }

  @Can(AccessPolicy, 'operate')
  @Post('from-chat')
  moveFromChat(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: moveMessageSchema }) dto: MoveMessageDto,
  ) {
    return this.service.moveFromChat(user, this.chat(id), dto.messageId);
  }

  @Can(AccessPolicy, 'operate')
  @Post(':noteId/to-chat')
  @HttpCode(204)
  moveToChat(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Param('noteId', { schema: idParamSchema }) noteId: string,
  ) {
    return this.service.moveToChat(user, this.chat(id), noteId);
  }

  @Can(AccessPolicy, 'operate')
  @Post(':noteId/archive')
  @HttpCode(204)
  archive(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Param('noteId', { schema: idParamSchema }) noteId: string,
  ) {
    return this.service.archive(user, this.chat(id), noteId);
  }
}

@Controller('shipments/:id/notes')
export class ShipmentNotesController extends NotesRoutes {
  protected readonly targetType = 'shipment';

  constructor(service: NotesService) {
    super(service);
  }
}

@Controller('tickets/:id/notes')
export class TicketNotesController extends NotesRoutes {
  protected readonly targetType = 'ticket';

  constructor(service: NotesService) {
    super(service);
  }
}
