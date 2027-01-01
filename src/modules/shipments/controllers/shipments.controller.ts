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
  assigneeOptionsQuerySchema,
  bulkUpdateSchema,
  changeStatusSchema,
  createShipmentSchema,
  filterLabelsQuerySchema,
  legOptionsQuerySchema,
  listShipmentsQuerySchema,
  priceCurrencyQuerySchema,
  setGoodsCostSchema,
  updateShipmentSchema,
  type AssigneeOptionsQuery,
  type BulkUpdateDto,
  type ChangeStatusDto,
  type CreateShipmentDto,
  type FilterLabelsQuery,
  type LegOptionsQuery,
  type ListShipmentsQuery,
  type PriceCurrencyQuery,
  type SetGoodsCostDto,
  type UpdateShipmentDto,
} from '../schemas/shipments.schemas.js';
import { ShipmentAssigneesService } from '../services/shipment-assignees.service.js';
import { ShipmentBulkService } from '../services/shipment-bulk.service.js';
import { ShipmentFilterLabelsService } from '../services/shipment-filter-labels.service.js';
import { ShipmentGoodsService } from '../services/shipment-goods.service.js';
import { ShipmentLegsService } from '../services/shipment-legs.service.js';
import { ShipmentsService } from '../services/shipments.service.js';

@Controller('shipments')
export class ShipmentsController {
  constructor(
    private readonly service: ShipmentsService,
    private readonly legs: ShipmentLegsService,
    private readonly assignees: ShipmentAssigneesService,
    private readonly goods: ShipmentGoodsService,
    private readonly filterLabels: ShipmentFilterLabelsService,
    private readonly bulk: ShipmentBulkService,
  ) {}

  @Can(AccessPolicy, 'operate')
  @Get()
  list(
    @CurrentUser() user: Principal,
    @Query({ schema: listShipmentsQuerySchema }) query: ListShipmentsQuery,
  ) {
    return this.service.list(user, query);
  }

  /** Declared before `:id`, which would otherwise swallow the path. */
  @Can(AccessPolicy, 'operate')
  @Get('leg-options')
  legOptions(
    @CurrentUser() user: Principal,
    @Query({ schema: legOptionsQuerySchema }) query: LegOptionsQuery,
  ) {
    return this.legs.options(user, query);
  }

  @Can(AccessPolicy, 'operate')
  @Get('assignee-options')
  assigneeOptions(
    @CurrentUser() user: Principal,
    @Query({ schema: assigneeOptionsQuerySchema }) query: AssigneeOptionsQuery,
  ) {
    return this.assignees.options(user, query);
  }

  @Can(AccessPolicy, 'operate')
  @Get('filter-labels')
  labels(
    @CurrentUser() user: Principal,
    @Query({ schema: filterLabelsQuerySchema }) query: FilterLabelsQuery,
  ) {
    return this.filterLabels.labels(user, query);
  }

  @Can(AccessPolicy, 'operate')
  @Get('price-currency')
  priceCurrency(
    @CurrentUser() user: Principal,
    @Query({ schema: priceCurrencyQuerySchema }) query: PriceCurrencyQuery,
  ) {
    return this.service.priceCurrency(user, query.customerId);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Get(':id/goods-costs')
  goodsCosts(@CurrentUser() user: Principal, @Param('id', { schema: idParamSchema }) id: string) {
    return this.goods.costs(user, id);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Put(':id/goods/:goodsId/cost')
  setGoodsCost(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Param('goodsId', { schema: idParamSchema }) goodsId: string,
    @Body({ schema: setGoodsCostSchema }) dto: SetGoodsCostDto,
    @Req() req: Request,
  ) {
    return this.goods.setCost(user, id, goodsId, dto.cost, clientMeta(req));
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
    @Body({ schema: createShipmentSchema }) dto: CreateShipmentDto,
    @Req() req: Request,
  ) {
    return this.service.create(user, dto, clientMeta(req));
  }

  /** Declared before `:id`, which would otherwise swallow the path. */
  @Can(AccessPolicy, 'operate')
  @Patch('bulk')
  bulkUpdate(
    @CurrentUser() user: Principal,
    @Body({ schema: bulkUpdateSchema }) dto: BulkUpdateDto,
    @Req() req: Request,
  ) {
    return this.bulk.update(user, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'operate')
  @Patch(':id')
  update(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updateShipmentSchema }) dto: UpdateShipmentDto,
    @Req() req: Request,
  ) {
    return this.service.update(user, id, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'operate')
  @Patch(':id/status')
  changeStatus(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: changeStatusSchema }) dto: ChangeStatusDto,
    @Req() req: Request,
  ) {
    return this.service.changeStatus(user, id, dto.status, clientMeta(req));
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
