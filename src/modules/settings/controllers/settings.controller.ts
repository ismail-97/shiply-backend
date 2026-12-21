import { Body, Controller, Get, Patch, Req } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import type { Principal } from '../../auth/auth.types.js';
import { clientMeta } from '../../../common/client-meta.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import { updateSettingsSchema, type UpdateSettingsDto } from '../schemas/settings.schemas.js';
import { SettingsService } from '../services/settings.service.js';

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  /** Every member needs the base currency to display amounts, so reading is open to all roles. */
  @Can.Anyone()
  @Get()
  get(@CurrentUser() user: Principal) {
    return this.settings.get(user);
  }

  @Can(AccessPolicy, 'manageSettings')
  @Patch()
  update(
    @CurrentUser() user: Principal,
    @Body({ schema: updateSettingsSchema }) dto: UpdateSettingsDto,
    @Req() req: Request,
  ) {
    return this.settings.update(user, dto, clientMeta(req));
  }
}
