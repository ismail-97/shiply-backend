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
  arriveStockSchema,
  createLossSchema,
  createStockSchema,
  goodsToStockSchema,
  listStockQuerySchema,
  setStockTicketSchema,
  updateStockSchema,
  type ArriveStockDto,
  type CreateLossDto,
  type CreateStockDto,
  type GoodsToStockDto,
  type ListStockQuery,
  type SetStockTicketDto,
  type UpdateStockDto,
} from '../schemas/stock.schemas.js';
import { GoodsToStockService } from '../services/goods-to-stock.service.js';
import { StockService } from '../services/stock.service.js';

@Controller()
export class StockController {
  constructor(
    private readonly service: StockService,
    private readonly goods: GoodsToStockService,
  ) {}

  @Can(AccessPolicy, 'viewMoney')
  @Get('stock')
  list(
    @CurrentUser() user: Principal,
    @Query({ schema: listStockQuerySchema }) query: ListStockQuery,
  ) {
    return this.service.list(user, query);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Get('stock/weight')
  weight(@CurrentUser() user: Principal) {
    return this.service.weight(user);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Get('stock/products')
  products(@CurrentUser() user: Principal) {
    return this.service.byProduct(user);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('stock')
  create(
    @CurrentUser() user: Principal,
    @Body({ schema: createStockSchema }) dto: CreateStockDto,
    @Req() req: Request,
  ) {
    return this.service.create(user, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Patch('stock/:id')
  update(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updateStockSchema }) dto: UpdateStockDto,
    @Req() req: Request,
  ) {
    return this.service.update(user, id, dto, clientMeta(req));
  }

  /** Goods of a shipment that nobody had bought after all. */
  @Can(AccessPolicy, 'viewMoney')
  @Post('shipments/:id/goods/:goodsId/to-stock')
  fromShipment(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Param('goodsId', { schema: idParamSchema }) goodsId: string,
    @Body({ schema: goodsToStockSchema }) dto: GoodsToStockDto,
    @Req() req: Request,
  ) {
    return this.goods.move(user, id, goodsId, dto.quantity, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Put('stock/:id/ticket')
  setTicket(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: setStockTicketSchema }) dto: SetStockTicketDto,
    @Req() req: Request,
  ) {
    return this.service.setTicket(user, id, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('stock/:id/arrive')
  @HttpCode(200)
  arrive(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: arriveStockSchema }) dto: ArriveStockDto,
    @Req() req: Request,
  ) {
    return this.service.arrive(user, id, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('stock/:id/archive')
  @HttpCode(204)
  archive(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Req() req: Request,
  ) {
    return this.service.archive(user, id, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('stock/:id/losses')
  addLoss(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: createLossSchema }) dto: CreateLossDto,
    @Req() req: Request,
  ) {
    return this.service.addLoss(user, id, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('stock/:id/losses/:lossId/archive')
  @HttpCode(200)
  removeLoss(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Param('lossId', { schema: idParamSchema }) lossId: string,
    @Req() req: Request,
  ) {
    return this.service.removeLoss(user, id, lossId, clientMeta(req));
  }
}
