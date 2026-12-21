import { Body, Controller, HttpCode, Post, Req, Res, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CurrentUser, Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { ApiError } from '../../common/api-error.js';
import { clientMeta } from '../../common/client-meta.js';
import type { Env } from '../../config/env.js';
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from './auth.cookies.js';
import {
  emailOnlySchema,
  loginSchema,
  resetPasswordSchema,
  selectTenantSchema,
  signupSchema,
  switchTenantSchema,
  verifyEmailSchema,
  type EmailOnlyDto,
  type LoginDto,
  type ResetPasswordDto,
  type SelectTenantDto,
  type SignupDto,
  type SwitchTenantDto,
  type VerifyEmailDto,
} from './auth.schemas.js';
import { AuthService, type AuthResult } from './auth.service.js';
import type { Principal } from './auth.types.js';
import { TokensService } from './tokens.service.js';

// Tighter per-IP limit for every auth route. Routes that carry an email also hit the per-account limit
// (see ThrottlerModule config in AppModule).
@Throttle({ default: { limit: 20, ttl: 60_000 } })
@Controller('auth')
export class AuthController {
  private readonly secureCookies: boolean;

  constructor(
    config: ConfigService<Env, true>,
    private readonly auth: AuthService,
    private readonly tokens: TokensService,
  ) {
    this.secureCookies = config.get('NODE_ENV', { infer: true }) === 'production';
  }

  @Public()
  @Post('signup')
  async signup(@Body({ schema: signupSchema }) dto: SignupDto, @Req() req: Request) {
    await this.auth.signup(dto, clientMeta(req));
    return { status: 'verification_required' as const };
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body({ schema: loginSchema }) dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(res, await this.auth.login(dto, clientMeta(req)));
  }

  @Public()
  @Post('select-tenant')
  @HttpCode(200)
  async selectTenant(
    @Body({ schema: selectTenantSchema }) dto: SelectTenantDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(res, await this.auth.selectTenant(dto, clientMeta(req)));
  }

  /** Reads the httpOnly refresh cookie, rotates it, and returns a fresh access token. */
  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      return this.respond(
        res,
        await this.auth.refresh(readRefreshCookie(req, this.secureCookies), clientMeta(req)),
      );
    } catch (err) {
      // A lost race means a sibling request just set a fresh cookie: clearing would sign the user out.
      if (!(err instanceof ApiError && err.code === 'REFRESH_RACE'))
        clearRefreshCookie(res, this.secureCookies);
      throw err;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(readRefreshCookie(req, this.secureCookies), clientMeta(req));
    clearRefreshCookie(res, this.secureCookies);
  }

  @Can.Anyone()
  @Post('logout-all')
  @HttpCode(204)
  async logoutAll(
    @CurrentUser() user: Principal,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.auth.logoutAll(user, clientMeta(req));
    clearRefreshCookie(res, this.secureCookies);
  }

  @Can.Anyone()
  @Post('switch-tenant')
  @HttpCode(200)
  async switchTenant(
    @CurrentUser() user: Principal,
    @Body({ schema: switchTenantSchema }) dto: SwitchTenantDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(res, await this.auth.switchTenant(user, dto, clientMeta(req)));
  }

  @Can.Anyone()
  @Get('me')
  me(@CurrentUser() user: Principal) {
    return this.auth.me(user);
  }

  @Public()
  @Post('verify-email')
  @HttpCode(204)
  async verifyEmail(@Body({ schema: verifyEmailSchema }) dto: VerifyEmailDto, @Req() req: Request) {
    await this.auth.verifyEmail(dto, clientMeta(req));
  }

  @Public()
  @Post('resend-verification')
  @HttpCode(202)
  resendVerification(@Body({ schema: emailOnlySchema }) dto: EmailOnlyDto) {
    this.auth.resendVerification(dto);
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(202)
  forgotPassword(@Body({ schema: emailOnlySchema }) dto: EmailOnlyDto, @Req() req: Request) {
    this.auth.forgotPassword(dto, clientMeta(req));
  }

  @Public()
  @Post('reset-password')
  @HttpCode(204)
  async resetPassword(
    @Body({ schema: resetPasswordSchema }) dto: ResetPasswordDto,
    @Req() req: Request,
  ) {
    await this.auth.resetPassword(dto, clientMeta(req));
  }

  private respond(res: Response, result: AuthResult) {
    if (result.refreshToken) {
      setRefreshCookie(
        res,
        this.secureCookies,
        result.refreshToken,
        this.tokens.refreshTtlMilliseconds,
      );
    }
    return result.body;
  }
}
