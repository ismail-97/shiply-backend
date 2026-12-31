import { Controller, Get, Param, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Principal } from '../../auth/auth.types.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import {
  monthReportQuerySchema,
  tripReportQuerySchema,
  type MonthReportQuery,
  type TripReportQuery,
} from '../schemas/reports.schemas.js';
import { ReportsService } from '../services/reports.service.js';

@Controller('reports')
export class ReportsController {
  constructor(private readonly service: ReportsService) {}

  @Can(AccessPolicy, 'viewMoney')
  @Get('tickets')
  trips(
    @CurrentUser() user: Principal,
    @Query({ schema: tripReportQuerySchema }) query: TripReportQuery,
  ) {
    return this.service.trips(user, query);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Get('tickets/:id')
  trip(@CurrentUser() user: Principal, @Param('id', { schema: idParamSchema }) id: string) {
    return this.service.trip(user, id);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Get('months')
  months(
    @CurrentUser() user: Principal,
    @Query({ schema: monthReportQuerySchema }) query: MonthReportQuery,
  ) {
    return this.service.months(user, query);
  }

  @Can(AccessPolicy, 'viewMoney')
  @Get('stock')
  looseStock(
    @CurrentUser() user: Principal,
    @Query({ schema: monthReportQuerySchema }) query: MonthReportQuery,
  ) {
    return this.service.looseStock(user, query);
  }
}
