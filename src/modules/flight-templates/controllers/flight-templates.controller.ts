import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import type { Principal } from '../../auth/auth.types.js';
import { clientMeta } from '../../../common/client-meta.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import {
  createFlightTemplateSchema,
  listFlightTemplatesQuerySchema,
  updateFlightTemplateSchema,
  type CreateFlightTemplateDto,
  type ListFlightTemplatesQuery,
  type UpdateFlightTemplateDto,
} from '../schemas/flight-templates.schemas.js';
import { FlightTemplatesService } from '../services/flight-templates.service.js';

@Controller('flight-templates')
export class FlightTemplatesController {
  constructor(private readonly service: FlightTemplatesService) {}

  @Can(AccessPolicy, 'operate')
  @Get()
  list(
    @CurrentUser() user: Principal,
    @Query({ schema: listFlightTemplatesQuerySchema }) query: ListFlightTemplatesQuery,
  ) {
    return this.service.list(user, query);
  }

  @Can(AccessPolicy, 'operate')
  @Post()
  create(
    @CurrentUser() user: Principal,
    @Body({ schema: createFlightTemplateSchema }) dto: CreateFlightTemplateDto,
    @Req() req: Request,
  ) {
    return this.service.create(user, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'operate')
  @Patch(':id')
  update(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updateFlightTemplateSchema }) dto: UpdateFlightTemplateDto,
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
