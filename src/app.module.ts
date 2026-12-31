import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { REDIS_CLIENT } from './modules/redis/constants/redis.constants.js';
import { RedisModule } from './modules/redis/redis.module.js';
import { RedisThrottlerStorage } from './modules/redis/services/redis-throttler-storage.js';
import { PermissionsModule } from './common/permissions/permissions.module.js';
import { validateEnv, type Env } from './config/env.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { MaintenanceModule } from './modules/maintenance/maintenance.module.js';
import { MailModule } from './modules/mail/mail.module.js';
import { ProfileModule } from './modules/profile/profile.module.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { AttachmentsModule } from './modules/attachments/attachments.module.js';
import { CostsModule } from './modules/costs/costs.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { ImportsModule } from './modules/imports/imports.module.js';
import { ChatModule } from './modules/chat/chat.module.js';
import { RealtimeBusModule } from './modules/realtime/realtime-bus.module.js';
import { RealtimeModule } from './modules/realtime/realtime.module.js';
import { StorageModule } from './modules/storage/storage.module.js';
import { AirlinesModule } from './modules/airlines/airlines.module.js';
import { BaggageTypesModule } from './modules/baggage-types/baggage-types.module.js';
import { ProductsModule } from './modules/products/products.module.js';
import { StockModule } from './modules/stock/stock.module.js';
import { OrdersModule } from './modules/orders/orders.module.js';
import { CategoriesModule } from './modules/categories/categories.module.js';
import { CountriesModule } from './modules/countries/countries.module.js';
import { CustomersModule } from './modules/customers/customers.module.js';
import { FlightTemplatesModule } from './modules/flight-templates/flight-templates.module.js';
import { FlightsModule } from './modules/flights/flights.module.js';
import { TicketsModule } from './modules/tickets/tickets.module.js';
import { TravelersModule } from './modules/travelers/travelers.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { PricingModule } from './modules/pricing/pricing.module.js';
import { PortalModule } from './modules/portal/portal.module.js';
import { ShipmentsModule } from './modules/shipments/shipments.module.js';
import { TeamModule } from './modules/team/team.module.js';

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
      useFactory: (config: ConfigService<Env, true>, redis: Redis | null) => ({
        // Counters live in Redis so every instance shares them and a restart does not reset them.
        // Without Redis the default in-memory storage is used (per process).
        storage: redis ? new RedisThrottlerStorage(redis) : undefined,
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
    ProductsModule,
    StockModule,
    OrdersModule,
    CountriesModule,
    CustomersModule,
    TravelersModule,
    FlightsModule,
    FlightTemplatesModule,
    TicketsModule,
    ShipmentsModule,
    PricingModule,
    PaymentsModule,
    PortalModule,
    SettingsModule,
    ProfileModule,
    AttachmentsModule,
    ChatModule,
    ImportsModule,
    CostsModule,
    ReportsModule,
    DashboardModule,
    RealtimeModule,
    HealthModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
