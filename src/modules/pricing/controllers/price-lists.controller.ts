import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import type { Principal } from '../../auth/auth.types.js';
import { clientMeta } from '../../../common/client-meta.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import {
  assignPriceListSchema,
  createPriceListSchema,
  createVersionSchema,
  listPriceListsQuerySchema,
  updatePriceListSchema,
  versionsQuerySchema,
  type AssignPriceListDto,
  type CreatePriceListDto,
  type CreateVersionDto,
  type ListPriceListsQuery,
  type UpdatePriceListDto,
  type VersionsQuery,
} from '../schemas/pricing.schemas.js';
import { PriceListsService } from '../services/price-lists.service.js';

@Controller('price-lists')
export class PriceListsController {
  constructor(private readonly service: PriceListsService) {}

  @Can(AccessPolicy, 'viewMoney')
  @Get()
  list(
    @CurrentUser() user: Principal,
    @Query({ schema: listPriceListsQuerySchema }) query: ListPriceListsQuery,
  ) {
    return this.service.list(user, query);
  }

  /** Which list a customer is on. Kept here so customer records never expose it to editors. */
  @Can(AccessPolicy, 'viewMoney')
  @Get('customers/:customerId')
  getForCustomer(
    @CurrentUser() user: Principal,
    @Param('customerId', { schema: idParamSchema }) customerId: string,
  ) {
    return this.service.getForCustomer(user, customerId);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Put('customers/:customerId')
  assignToCustomer(
    @CurrentUser() user: Principal,
    @Param('customerId', { schema: idParamSchema }) customerId: string,
    @Body({ schema: assignPriceListSchema }) dto: AssignPriceListDto,
    @Req() req: Request,
  ) {
    return this.service.assignToCustomer(user, customerId, dto.priceListId, clientMeta(req));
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
    @Body({ schema: createPriceListSchema }) dto: CreatePriceListDto,
    @Req() req: Request,
  ) {
    return this.service.create(user, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Patch(':id')
  update(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updatePriceListSchema }) dto: UpdatePriceListDto,
    @Req() req: Request,
  ) {
    return this.service.update(user, id, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Get(':id/versions')
  versions(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Query({ schema: versionsQuerySchema }) query: VersionsQuery,
  ) {
    return this.service.listVersions(user, id, query);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post(':id/versions')
  addVersion(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: createVersionSchema }) dto: CreateVersionDto,
    @Req() req: Request,
  ) {
    return this.service.addVersion(user, id, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post(':id/archive')
  @HttpCode(200)
  archive(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Req() req: Request,
  ) {
    return this.service.setArchived(user, id, true, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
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
