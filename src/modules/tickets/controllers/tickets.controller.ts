import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import type { Principal } from '../../auth/auth.types.js';
import { clientMeta } from '../../../common/client-meta.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import {
  createTicketSchema,
  listTicketsQuerySchema,
  updateTicketSchema,
  type CreateTicketDto,
  type ListTicketsQuery,
  type UpdateTicketDto,
} from '../schemas/tickets.schemas.js';
import { TicketsService } from '../services/tickets.service.js';

@Controller('tickets')
export class TicketsController {
  constructor(private readonly service: TicketsService) {}

  @Can(AccessPolicy, 'operate')
  @Get()
  list(
    @CurrentUser() user: Principal,
    @Query({ schema: listTicketsQuerySchema }) query: ListTicketsQuery,
  ) {
    return this.service.list(user, query);
  }

  @Can(AccessPolicy, 'operate')
  @Get(':id')
  get(@CurrentUser() user: Principal, @Param('id', { schema: idParamSchema }) id: string) {
    return this.service.get(user, id);
  }

  @Can(AccessPolicy, 'operate')
  @Post()
  create(
    @CurrentUser() user: Principal,
    @Body({ schema: createTicketSchema }) dto: CreateTicketDto,
    @Req() req: Request,
  ) {
    return this.service.create(user, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'operate')
  @Patch(':id')
  update(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updateTicketSchema }) dto: UpdateTicketDto,
    @Req() req: Request,
  ) {
    return this.service.update(user, id, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'operate')
  @Post(':id/archive')
  @HttpCode(200)
  archive(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Req() req: Request,
  ) {
    return this.service.setArchived(user, id, true, clientMeta(req));
  }

  @Can(AccessPolicy, 'operate')
  @Post(':id/unarchive')
  @HttpCode(200)
  unarchive(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Req() req: Request,
  ) {
    return this.service.setArchived(user, id, false, clientMeta(req));
  }
}
