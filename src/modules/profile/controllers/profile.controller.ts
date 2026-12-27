import { Body, Controller, Delete, Get, HttpCode, Post, Req } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import { clientMeta } from '../../../common/client-meta.js';
import type { Principal } from '../../auth/auth.types.js';
import {
  finishAvatarSchema,
  startAvatarSchema,
  type FinishAvatarDto,
  type StartAvatarDto,
} from '../schemas/profile.schemas.js';
import { ProfileService } from '../services/profile.service.js';

/** Always the caller's own account, so any signed-in person may use it. */
@Controller('profile')
export class ProfileController {
  constructor(private readonly service: ProfileService) {}

  @Can.Anyone()
  @Get()
  get(@CurrentUser() user: Principal) {
    return this.service.get(user);
  }

  @Can.Anyone()
  @Post('avatar')
  startAvatar(
    @CurrentUser() user: Principal,
    @Body({ schema: startAvatarSchema }) dto: StartAvatarDto,
  ) {
    return this.service.startAvatar(user, dto);
  }

  @Can.Anyone()
  @Post('avatar/complete')
  @HttpCode(200)
  finishAvatar(
    @CurrentUser() user: Principal,
    @Body({ schema: finishAvatarSchema }) dto: FinishAvatarDto,
    @Req() req: Request,
  ) {
    return this.service.finishAvatar(user, dto, clientMeta(req));
  }

  @Can.Anyone()
  @Delete('avatar')
  @HttpCode(204)
  removeAvatar(@CurrentUser() user: Principal, @Req() req: Request) {
    return this.service.removeAvatar(user, clientMeta(req));
  }
}
