import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Principal } from '../../auth/auth.types.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import { dashboardQuerySchema, type DashboardQuery } from '../schemas/dashboard.schemas.js';
import { DashboardService } from '../services/dashboard.service.js';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly service: DashboardService) {}

  @Can(AccessPolicy, 'operate')
  @Get()
  get(
    @CurrentUser() user: Principal,
    @Query({ schema: dashboardQuerySchema }) query: DashboardQuery,
  ) {
    return this.service.get(user, query);
  }
}
