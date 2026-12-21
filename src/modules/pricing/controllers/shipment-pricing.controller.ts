import { Body, Controller, Get, Param, Put, Req } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import type { Principal } from '../../auth/auth.types.js';
import { clientMeta } from '../../../common/client-meta.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import { manualPricingSchema, type ManualPricingDto } from '../schemas/pricing.schemas.js';
import { ShipmentPricingService } from '../services/shipment-pricing.service.js';

@Controller('shipments/:id')
export class ShipmentPricingController {
  constructor(private readonly service: ShipmentPricingService) {}

  /** Staff only: the portal has its own route, filtered to the customer. */
  @Can(AccessPolicy, 'operate')
  @Get('price')
  get(@CurrentUser() user: Principal, @Param('id', { schema: idParamSchema }) id: string) {
    return this.service.get(user, id);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Put('pricing')
  set(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: manualPricingSchema }) dto: ManualPricingDto,
    @Req() req: Request,
  ) {
    return this.service.set(user, id, dto, clientMeta(req));
  }
}
