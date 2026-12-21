import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import type { Principal } from '../../auth/auth.types.js';
import { clientMeta } from '../../../common/client-meta.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import {
  createFlightSchema,
  listFlightsQuerySchema,
  updateFlightSchema,
  type CreateFlightDto,
  type ListFlightsQuery,
  type UpdateFlightDto,
} from '../schemas/flights.schemas.js';
import { FlightsService } from '../services/flights.service.js';

@Controller('flights')
export class FlightsController {
  constructor(private readonly service: FlightsService) {}

  @Can(AccessPolicy, 'operate')
  @Get()
  list(
    @CurrentUser() user: Principal,
    @Query({ schema: listFlightsQuerySchema }) query: ListFlightsQuery,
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
    @Body({ schema: createFlightSchema }) dto: CreateFlightDto,
    @Req() req: Request,
  ) {
    return this.service.create(user, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'operate')
  @Patch(':id')
  update(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updateFlightSchema }) dto: UpdateFlightDto,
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
