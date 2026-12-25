import { Inject, Injectable, Logger } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../redis/constants/redis.constants.js';
import { StorageService } from '../storage/storage.service.js';

const TIMEOUT_MS = 2000;

/** Redis and storage checks. The reason for a failure is logged, never returned: the route is public. */
@Injectable()
export class DependencyHealthIndicator {
  private readonly logger = new Logger(DependencyHealthIndicator.name);

  constructor(
    private readonly indicators: HealthIndicatorService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis | null,
    private readonly storage: StorageService,
  ) {}

  redisCheck() {
    const redis = this.redis;
    // Not configured: nothing to check, and no "redis" entry in the report.
    if (!redis) return Promise.resolve({});
    return this.check('redis', () => redis.ping());
  }

  storageCheck() {
    return this.check('storage', () => this.storage.ping(AbortSignal.timeout(TIMEOUT_MS)));
  }

  private async check(name: string, probe: () => Promise<unknown>) {
    const indicator = this.indicators.check(name);
    try {
      await probe();
      return indicator.up();
    } catch (err) {
      this.logger.error(`${name} is unreachable`, err as Error);
      return indicator.down();
    }
  }
}
