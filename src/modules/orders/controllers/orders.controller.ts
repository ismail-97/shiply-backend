import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import type { Principal } from '../../auth/auth.types.js';
import { clientMeta } from '../../../common/client-meta.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import {
  createReturnSchema,
  listOrdersQuerySchema,
  saveOrderSchema,
  type CreateReturnDto,
  type ListOrdersQuery,
  type SaveOrderDto,
} from '../schemas/orders.schemas.js';
import { OrdersService } from '../services/orders.service.js';

@Controller('orders')
export class OrdersController {
  constructor(private readonly service: OrdersService) {}

  @Can(AccessPolicy, 'viewMoney')
  @Get()
  list(
    @CurrentUser() user: Principal,
    @Query({ schema: listOrdersQuerySchema }) query: ListOrdersQuery,
  ) {
    return this.service.list(user, query);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Get(':id')
  get(@CurrentUser() user: Principal, @Param('id', { schema: idParamSchema }) id: string) {
    return this.service.get(user, id);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post()
  create(
    @CurrentUser() user: Principal,
    @Body({ schema: saveOrderSchema }) dto: SaveOrderDto,
    @Req() req: Request,
  ) {
    return this.service.create(user, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Patch(':id')
  update(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: saveOrderSchema }) dto: SaveOrderDto,
    @Req() req: Request,
  ) {
    return this.service.update(user, id, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post(':id/returns')
  addReturn(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: createReturnSchema }) dto: CreateReturnDto,
    @Req() req: Request,
  ) {
    return this.service.addReturn(user, id, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post(':id/returns/:returnId/archive')
  @HttpCode(200)
  removeReturn(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Param('returnId', { schema: idParamSchema }) returnId: string,
    @Req() req: Request,
  ) {
    return this.service.removeReturn(user, id, returnId, clientMeta(req));
  }
}
