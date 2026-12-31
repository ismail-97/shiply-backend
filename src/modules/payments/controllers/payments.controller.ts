import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import type { Principal } from '../../auth/auth.types.js';
import { clientMeta } from '../../../common/client-meta.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import {
  createPaymentSchema,
  latestRateQuerySchema,
  listPaymentsQuerySchema,
  voidPaymentSchema,
  type CreatePaymentDto,
  type LatestRateQuery,
  type ListPaymentsQuery,
  type VoidPaymentDto,
} from '../schemas/payments.schemas.js';
import { ExchangeRatesService } from '../services/exchange-rates.service.js';
import { PaymentsService } from '../services/payments.service.js';

@Controller()
export class PaymentsController {
  constructor(
    private readonly service: PaymentsService,
    private readonly exchangeRates: ExchangeRatesService,
  ) {}

  @Can(AccessPolicy, 'viewMoney')
  @Get('payments')
  list(
    @CurrentUser() user: Principal,
    @Query({ schema: listPaymentsQuerySchema }) query: ListPaymentsQuery,
  ) {
    return this.service.list(user, query);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('shipments/:id/payments')
  create(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: createPaymentSchema }) dto: CreatePaymentDto,
    @Req() req: Request,
  ) {
    return this.service.create(user, id, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('orders/:id/payments')
  payOrder(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: createPaymentSchema }) dto: CreatePaymentDto,
    @Req() req: Request,
  ) {
    return this.service.createForOrder(user, id, 'payment', dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('orders/:id/refunds')
  refundOrder(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: createPaymentSchema }) dto: CreatePaymentDto,
    @Req() req: Request,
  ) {
    return this.service.createForOrder(user, id, 'refund', dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Post('payments/:id/void')
  @HttpCode(200)
  void(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: voidPaymentSchema }) dto: VoidPaymentDto,
    @Req() req: Request,
  ) {
    return this.service.void(user, id, dto.reason, clientMeta(req));
  }

  @Can(AccessPolicy, 'viewMoney')
  @Get('exchange-rates/latest')
  latestRate(
    @CurrentUser() user: Principal,
    @Query({ schema: latestRateQuerySchema }) query: LatestRateQuery,
  ) {
    return this.exchangeRates.latest(user, query);
  }
}
