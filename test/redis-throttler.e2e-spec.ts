import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEY_PREFIX } from '../src/modules/redis/constants/redis.constants.js';
import { RedisThrottlerStorage } from '../src/modules/redis/services/redis-throttler-storage.js';
import { testRedisUrl, useTestEnv } from './helpers.js';

useTestEnv();

describe('RedisThrottlerStorage (e2e)', () => {
  let redisA: Redis;
  let redisB: Redis;
  let deadRedis: Redis;

  beforeAll(async () => {
    const options = { keyPrefix: KEY_PREFIX };
    redisA = new Redis(testRedisUrl(), options);
    redisB = new Redis(testRedisUrl(), options);
    await redisA.flushdb();
    deadRedis = new Redis('redis://127.0.0.1:1', {
      ...options,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      lazyConnect: true,
      commandTimeout: 300,
    });
  });

  afterAll(async () => {
    await redisA.flushdb();
    redisA.disconnect();
    redisB.disconnect();
    deadRedis.disconnect();
  });

  it('counts hits and blocks past the limit', async () => {
    const store = new RedisThrottlerStorage(redisA);
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await store.increment('k1', 60_000, 3, 0, 'default'));
    expect(results.map((r) => r.totalHits)).toEqual([1, 2, 3, 4]);
    expect(results.map((r) => r.isBlocked)).toEqual([false, false, false, true]);
    expect(results[0].timeToExpire).toBeGreaterThan(0);
    expect(results[3].timeToBlockExpire).toBeGreaterThan(0);
  });

  it('shares the count between instances', async () => {
    const a = new RedisThrottlerStorage(redisA);
    const b = new RedisThrottlerStorage(redisB);
    await a.increment('shared', 60_000, 2, 0, 'default');
    await b.increment('shared', 60_000, 2, 0, 'default');
    const third = await a.increment('shared', 60_000, 2, 0, 'default');
    expect(third.isBlocked).toBe(true);
  });

  it('keeps separate counters per throttler name and key', async () => {
    const store = new RedisThrottlerStorage(redisA);
    await store.increment('iso', 60_000, 1, 0, 'default');
    const other = await store.increment('iso', 60_000, 1, 0, 'account');
    const otherKey = await store.increment('iso-2', 60_000, 1, 0, 'default');
    expect(other.isBlocked).toBe(false);
    expect(otherKey.isBlocked).toBe(false);
  });

  it('forgets a key when its window ends', async () => {
    const store = new RedisThrottlerStorage(redisA);
    await store.increment('short', 400, 1, 0, 'default');
    expect((await store.increment('short', 400, 1, 0, 'default')).isBlocked).toBe(true);
    await new Promise((r) => setTimeout(r, 600));
    const again = await store.increment('short', 400, 1, 0, 'default');
    expect(again).toMatchObject({ totalHits: 1, isBlocked: false });
  });

  it('keeps blocking for the block duration after the window', async () => {
    const store = new RedisThrottlerStorage(redisA);
    await store.increment('blk', 300, 1, 5_000, 'default');
    await store.increment('blk', 300, 1, 5_000, 'default'); // exceeds: blocked for 5s
    await new Promise((r) => setTimeout(r, 500)); // the 300ms window is over
    const res = await store.increment('blk', 300, 1, 5_000, 'default');
    expect(res.isBlocked).toBe(true);
  });

  it('falls back to per-instance limits when Redis is unreachable', async () => {
    const store = new RedisThrottlerStorage(deadRedis);
    const first = await store.increment('down', 60_000, 1, 0, 'default');
    const second = await store.increment('down', 60_000, 1, 0, 'default');
    expect(first.isBlocked).toBe(false);
    expect(second.isBlocked).toBe(true);
  });
});
