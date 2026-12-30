import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import type { Principal } from '../../auth/auth.types.js';
import { clientMeta } from '../../../common/client-meta.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import {
  createCostSchema,
  listCostsQuerySchema,
  type CreateCostDto,
  type ListCostsQuery,
} from '../schemas/costs.schemas.js';
import { CostsService } from '../services/costs.service.js';

@Controller()
export class CostsController {
  constructor(private readonly service: CostsService) {}

  @Can(AccessPolicy, 'viewMoney')
  @Get('tickets/:id/costs')
  list(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Query({ schema: listCostsQuerySchema }) query: ListCostsQuery,
  ) {
    return this.service.list(user, { ticketId: id }, query);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('tickets/:id/costs')
  create(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: createCostSchema }) dto: CreateCostDto,
    @Req() req: Request,
  ) {
    return this.service.create(user, { ticketId: id }, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Get('shipments/:id/costs')
  listOfShipment(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Query({ schema: listCostsQuerySchema }) query: ListCostsQuery,
  ) {
    return this.service.list(user, { shipmentId: id }, query);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('shipments/:id/costs')
  createOnShipment(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: createCostSchema }) dto: CreateCostDto,
    @Req() req: Request,
  ) {
    return this.service.create(user, { shipmentId: id }, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('costs/:id/archive')
  @HttpCode(200)
  archive(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Req() req: Request,
  ) {
    return this.service.setArchived(user, id, true, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('costs/:id/unarchive')
  @HttpCode(200)
  unarchive(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Req() req: Request,
  ) {
    return this.service.setArchived(user, id, false, clientMeta(req));
  }
}
