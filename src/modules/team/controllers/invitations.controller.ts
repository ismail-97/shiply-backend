import { Body, Controller, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CurrentUser, Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { setRefreshCookie } from '../../auth/auth.cookies.js';
import type { Principal } from '../../auth/auth.types.js';
import { TokensService } from '../../auth/tokens.service.js';
import { clientMeta } from '../../../common/client-meta.js';
import type { Env } from '../../../config/env.js';
import {
  acceptInvitationSchema,
  invitationPreviewQuerySchema,
  registerInvitationSchema,
  type AcceptInvitationDto,
  type RegisterInvitationDto,
} from '../schemas/team.schemas.js';
import { InvitationsService } from '../services/invitations.service.js';

/** Routes the invitee uses. They belong to no company yet, so access is by possession of the secret link. */
@Throttle({ default: { limit: 20, ttl: 60_000 } })
@Controller('invitations')
export class InvitationsController {
  private readonly secureCookies: boolean;

  constructor(
    config: ConfigService<Env, true>,
    private readonly invitations: InvitationsService,
    private readonly tokens: TokensService,
  ) {
    this.secureCookies = config.get('NODE_ENV', { infer: true }) === 'production';
  }

  @Public()
  @Get('preview')
  preview(@Query({ schema: invitationPreviewQuerySchema }) query: { token: string }) {
    return this.invitations.preview(query.token);
  }

  @Public()
  @Post('register')
  @HttpCode(200)
  async register(
    @Body({ schema: registerInvitationSchema }) dto: RegisterInvitationDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.invitations.register(dto, clientMeta(req));
    if (result.refreshToken)
      setRefreshCookie(
        res,
        this.secureCookies,
        result.refreshToken,
        this.tokens.refreshTtlMilliseconds,
      );
    return result.body;
  }

  @Can.Anyone()
  @Post('accept')
  @HttpCode(200)
  accept(
    @CurrentUser() user: Principal,
    @Body({ schema: acceptInvitationSchema }) dto: AcceptInvitationDto,
    @Req() req: Request,
  ) {
    return this.invitations.accept(user, dto, clientMeta(req));
  }
}
