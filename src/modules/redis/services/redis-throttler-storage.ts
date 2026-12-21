import { Logger } from '@nestjs/common';
import { ThrottlerStorageService, type ThrottlerStorage } from '@nestjs/throttler';
import type { Redis } from 'ioredis';

/**
 * One atomic step per request, so concurrent instances never miscount. Fixed window: the first hit starts
 * the window; past the limit the key is blocked for `blockMs` (the window length unless configured).
 * Returns { hits, windowMs, blocked, blockMs }.
 */
const HIT_SCRIPT = `
local blockMs = redis.call('PTTL', KEYS[2])
if blockMs > 0 then
  return { tonumber(redis.call('GET', KEYS[1]) or '0'), redis.call('PTTL', KEYS[1]), 1, blockMs }
end
local hits = redis.call('INCR', KEYS[1])
local windowMs = redis.call('PTTL', KEYS[1])
if hits == 1 or windowMs < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  windowMs = tonumber(ARGV[1])
end
if hits > tonumber(ARGV[2]) then
  local block = tonumber(ARGV[3])
  if block > 0 then
    redis.call('SET', KEYS[2], '1', 'PX', block)
    return { hits, windowMs, 1, block }
  end
  return { hits, windowMs, 1, windowMs }
end
return { hits, windowMs, 0, 0 }
`;

type HitCommand = (...args: (string | number)[]) => Promise<[number, number, number, number]>;

type HitRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

const seconds = (ms: number) => Math.max(0, Math.ceil(ms / 1000));

/**
 * Rate-limit counters in Redis, shared by every app instance and surviving restarts. If Redis is
 * unreachable it falls back to per-process counters rather than dropping the limit altogether.
 */
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly fallback = new ThrottlerStorageService();
  private readonly hit: HitCommand;

  constructor(redis: Redis) {
    redis.defineCommand('throttleHit', { numberOfKeys: 2, lua: HIT_SCRIPT });
    this.hit = (redis as unknown as { throttleHit: HitCommand }).throttleHit.bind(redis);
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<HitRecord> {
    // `{key}` is a hash tag: both keys land on one shard if this ever runs on a Redis cluster.
    const base = `throttle:{${key}}:${throttlerName}`;
    try {
      const [hits, windowMs, blocked, blockMs] = await this.hit(
        `${base}:hits`,
        `${base}:block`,
        ttl,
        limit,
        Math.max(0, blockDuration),
      );
      return {
        totalHits: hits,
        timeToExpire: seconds(windowMs),
        isBlocked: blocked === 1,
        timeToBlockExpire: blocked === 1 ? seconds(blockMs) : 0,
      };
    } catch (err) {
      this.logger.error(
        `Redis unavailable, using per-instance rate limits: ${(err as Error).message}`,
      );
      return this.fallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }
  }
}
