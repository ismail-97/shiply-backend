import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateEnv } from '../src/config/env.js';
import { RedisModule } from '../src/modules/redis/redis.module.js';
import { CacheService } from '../src/modules/redis/services/cache.service.js';
import { REDIS_CLIENT } from '../src/modules/redis/constants/redis.constants.js';
import { useTestEnv } from './helpers.js';

describe('CacheService', () => {
  let cache: CacheService;
  let redis: Redis;
  let close: () => Promise<void>;

  beforeAll(async () => {
    useTestEnv();
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }), RedisModule],
    }).compile();
    await moduleRef.init();
    cache = moduleRef.get(CacheService);
    redis = moduleRef.get(REDIS_CLIENT);
    close = () => moduleRef.close();
  });

  afterAll(async () => {
    await redis.flushdb();
    await close();
  });

  it('stores JSON and returns null on a miss', async () => {
    await cache.set('t:a', { n: 1 }, 30);
    expect(await cache.get('t:a')).toEqual({ n: 1 });
    expect(await cache.get('t:missing')).toBeNull();
  });

  it('expires entries', async () => {
    await cache.set('t:ttl', 'x', 1);
    await new Promise((r) => setTimeout(r, 1200));
    expect(await cache.get('t:ttl')).toBeNull();
  });

  it('deletes by key and by pattern, only under its own prefix', async () => {
    await cache.set('t:p:1', 1, 30);
    await cache.set('t:p:2', 2, 30);
    await cache.set('t:q:1', 3, 30);
    await cache.delByPattern('t:p:*');
    expect(await cache.get('t:p:1')).toBeNull();
    expect(await cache.get('t:p:2')).toBeNull();
    expect(await cache.get('t:q:1')).toBe(3);
    await cache.del('t:q:1');
    expect(await cache.get('t:q:1')).toBeNull();
  });
});
