import { Controller, Get, Param, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Principal } from '../../auth/auth.types.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import {
  portalFlightsQuerySchema,
  portalShipmentsQuerySchema,
  type PortalFlightsQuery,
  type PortalShipmentsQuery,
} from '../schemas/portal.schemas.js';
import { PortalService } from '../services/portal.service.js';

@Controller('portal')
export class PortalController {
  constructor(private readonly service: PortalService) {}

  @Can(AccessPolicy, 'usePortal')
  @Get('shipments')
  shipments(
    @CurrentUser() user: Principal,
    @Query({ schema: portalShipmentsQuerySchema }) query: PortalShipmentsQuery,
  ) {
    return this.service.listShipments(user, query);
  }

  @Can(AccessPolicy, 'usePortal')
  @Get('shipments/:id')
  shipment(@CurrentUser() user: Principal, @Param('id', { schema: idParamSchema }) id: string) {
    return this.service.getShipment(user, id);
  }

  @Can(AccessPolicy, 'usePortal')
  @Get('shipments/:id/price')
  price(@CurrentUser() user: Principal, @Param('id', { schema: idParamSchema }) id: string) {
    return this.service.getPrice(user, id);
  }

  @Can(AccessPolicy, 'usePortal')
  @Get('flights')
  flights(
    @CurrentUser() user: Principal,
    @Query({ schema: portalFlightsQuerySchema }) query: PortalFlightsQuery,
  ) {
    return this.service.listFlights(user, query);
  }
}
