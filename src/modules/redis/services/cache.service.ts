import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { KEY_PREFIX, REDIS_CLIENT } from '../constants/redis.constants.js';

/**
 * JSON cache on Redis. It fails open: if Redis is down, reads miss and writes are skipped (logged), so a
 * cache outage costs speed, never availability. Don't use it for anything that must not be lost.
 */
@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);

  /** `null` when Redis is not configured: nothing is cached. */
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis | null) {}

  async get<T>(key: string): Promise<T | null> {
    if (!this.redis) return null;
    try {
      const raw = await this.redis.get(key);
      return raw === null ? null : (JSON.parse(raw) as T);
    } catch (err) {
      this.logger.warn(`cache get "${key}" failed: ${(err as Error).message}`);
      return null;
    }
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (err) {
      this.logger.warn(`cache set "${key}" failed: ${(err as Error).message}`);
    }
  }

  /** Throws on failure: callers that invalidate security-relevant entries must know it did not happen. */
  async del(...keys: string[]): Promise<void> {
    if (this.redis && keys.length > 0) await this.redis.del(...keys);
  }

  /** Deletes every key matching a glob (SCAN, never KEYS). Same strictness as `del`. */
  async delByPattern(pattern: string): Promise<void> {
    if (!this.redis) return;
    // SCAN is not prefixed by the client: match and return the full key names.
    const stream = this.redis.scanStream({ match: KEY_PREFIX + pattern, count: 200 });
    for await (const keys of stream as AsyncIterable<string[]>) {
      await this.del(...keys.map((k) => k.slice(KEY_PREFIX.length)));
    }
  }
}
