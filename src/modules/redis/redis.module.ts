import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { Env } from '../../config/env.js';
import { KEY_PREFIX, REDIS_CLIENT } from './constants/redis.constants.js';
import { CacheService } from './services/cache.service.js';

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      // null when REDIS_URL is unset: every consumer then uses its in-process fallback.
      useFactory: (config: ConfigService<Env, true>): Redis | null => {
        const url = config.get('REDIS_URL', { infer: true });
        if (!url) return null;
        return new Redis(url, {
          keyPrefix: KEY_PREFIX,
          maxRetriesPerRequest: 2, // fail fast so the cache can fail open instead of hanging requests
          commandTimeout: 1000,
          connectTimeout: 3000,
        });
      },
    },
    CacheService,
  ],
  exports: [REDIS_CLIENT, CacheService],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis | null) {}

  async onApplicationShutdown(): Promise<void> {
    await this.redis?.quit().catch(() => this.redis?.disconnect());
  }
}
