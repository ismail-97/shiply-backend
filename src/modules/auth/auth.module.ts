import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { SequelizeModule } from '@nestjs/sequelize';
import type { Env } from '../../config/env.js';
import { AuthToken, Membership, RefreshToken, Tenant, User } from '../../database/models/index.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthProvider } from './jwt-auth.provider.js';
import { SessionCache } from './session-cache.service.js';
import { PasswordService } from './password.service.js';
import { TokensService } from './tokens.service.js';

@Module({
  imports: [
    SequelizeModule.forFeature([User, Tenant, Membership, RefreshToken, AuthToken]),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        secret: config.get('JWT_ACCESS_SECRET', { infer: true }),
        signOptions: { algorithm: 'HS256' as const },
        verifyOptions: { algorithms: ['HS256' as const] }, // pin the algorithm: no "alg: none" / downgrade tricks
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, TokensService, PasswordService, JwtAuthProvider, SessionCache],
  exports: [AuthService, TokensService, PasswordService, SessionCache, JwtAuthProvider],
})
export class AuthModule {}
