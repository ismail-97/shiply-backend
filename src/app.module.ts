import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { REDIS_CLIENT } from './redis/constants/redis.constants.js';
import { RedisModule } from './redis/redis.module.js';
import { RedisThrottlerStorage } from './redis/services/redis-throttler-storage.js';
import { PermissionsModule } from './common/permissions/permissions.module.js';
import { validateEnv, type Env } from './config/env.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { MaintenanceModule } from './maintenance/maintenance.module.js';
import { MailModule } from './mail/mail.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { AttachmentsModule } from './attachments/attachments.module.js';
import { CostsModule } from './costs/costs.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { ImportsModule } from './imports/imports.module.js';
import { ChatModule } from './chat/chat.module.js';
import { RealtimeBusModule } from './realtime/realtime-bus.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';
import { StorageModule } from './storage/storage.module.js';
import { AirlinesModule } from './airlines/airlines.module.js';
import { BaggageTypesModule } from './baggage-types/baggage-types.module.js';
import { CategoriesModule } from './categories/categories.module.js';
import { CountriesModule } from './countries/countries.module.js';
import { CustomersModule } from './customers/customers.module.js';
import { FlightsModule } from './flights/flights.module.js';
import { TicketsModule } from './tickets/tickets.module.js';
import { TravelersModule } from './travelers/travelers.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { PricingModule } from './pricing/pricing.module.js';
import { PortalModule } from './portal/portal.module.js';
import { ShipmentsModule } from './shipments/shipments.module.js';
import { TeamModule } from './team/team.module.js';

const MINUTE = 60_000;

function bodyEmail(req: Record<string, any>): string | null {
  const email: unknown = req.body?.email;
  return typeof email === 'string' && email.length > 0 ? email.trim().toLowerCase() : null;
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    // Auth guard is global: every route needs sign-in unless marked @Public().
    // Providers/stores for sessions & refresh tokens are NOT used: we verify our own JWTs (JwtAuthProvider)
    // and keep refresh tokens in Postgres (TokensService).
    AuthenticationModule.forRoot({}),
    // Deny by default: a route with no @Can(), @Can.Anyone() or @Public() answers 403. Must come after authentication.
    AuthorizationModule.forRoot(),
    PermissionsModule,
    ThrottlerModule.forRootAsync({
      inject: [ConfigService, REDIS_CLIENT],
      useFactory: (config: ConfigService<Env, true>, redis: Redis) => ({
        // Counters live in Redis so every instance shares them and a restart does not reset them.
        storage: new RedisThrottlerStorage(redis),
        skipIf: () => !config.get('RATE_LIMIT_ENABLED', { infer: true }),
        throttlers: [
          // Per client IP.
          { name: 'default', ttl: MINUTE, limit: 120 },
          // Per account (email in the body), regardless of IP: stops distributed password guessing.
          // Trade-off: someone can burn a victim's budget and briefly block their sign-in (15 min).
          {
            name: 'account',
            ttl: 15 * MINUTE,
            limit: 10,
            getTracker: (req) => `account:${bodyEmail(req)}`,
            skipIf: (ctx) => bodyEmail(ctx.switchToHttp().getRequest()) === null,
          },
        ],
      }),
    }),
    DatabaseModule,
    RedisModule,
    RealtimeBusModule,
    StorageModule,
    AuditModule,
    MailModule,
    MaintenanceModule,
    AuthModule,
    TeamModule,
    AirlinesModule,
    BaggageTypesModule,
    CategoriesModule,
    CountriesModule,
    CustomersModule,
    TravelersModule,
    FlightsModule,
    TicketsModule,
    ShipmentsModule,
    PricingModule,
    PaymentsModule,
    PortalModule,
    SettingsModule,
    AttachmentsModule,
    ChatModule,
    ImportsModule,
    CostsModule,
    ReportsModule,
    RealtimeModule,
    HealthModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
