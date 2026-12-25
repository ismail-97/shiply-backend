import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../redis/constants/redis.constants.js';
import { RealtimeBus } from '../realtime/realtime-bus.service.js';
import type { Principal } from './auth.types.js';

/** Upper bound on how long a missed invalidation can keep serving a stale principal. */
const PRINCIPAL_TTL_SECONDS = 30;
/** Index sets only need to outlive the entries they point at. */
const INDEX_TTL_SECONDS = 600;

const entryKey = (sid: string) => `session:${sid}`;
const userIndex = (userId: string) => `session-index:user:${userId}`;
const tenantIndex = (tenantId: string) => `session-index:tenant:${tenantId}`;

/**
 * The authenticated principal of each live session, so a request costs one Redis read instead of a
 * transaction plus a join. An entry exists only while the session's refresh family is active and the
 * membership is active, so evicting it is what makes logout, suspension and role changes immediate.
 *
 * Reads and writes fail open (a miss falls back to the database). Evictions run after the database change
 * is committed; if one fails it is logged and the entry still dies within PRINCIPAL_TTL_SECONDS.
 */
@Injectable()
export class SessionCache {
  private readonly logger = new Logger(SessionCache.name);

  constructor(
    /** `null` when Redis is not configured: nothing is cached, so every request reads the database. */
    @Inject(REDIS_CLIENT) private readonly redis: Redis | null,
    private readonly bus: RealtimeBus,
  ) {}

  async get(sessionId: string): Promise<Principal | null> {
    if (!this.redis) return null;
    try {
      const raw = await this.redis.get(entryKey(sessionId));
      return raw === null ? null : (JSON.parse(raw) as Principal);
    } catch (err) {
      this.logger.warn(`session cache read failed: ${(err as Error).message}`);
      return null;
    }
  }

  async put(principal: Principal): Promise<void> {
    if (!this.redis) return;
    const { sessionId, userId, tenantId } = principal;
    try {
      await this.redis
        .multi()
        .set(entryKey(sessionId), JSON.stringify(principal), 'EX', PRINCIPAL_TTL_SECONDS)
        .sadd(userIndex(userId), sessionId)
        .expire(userIndex(userId), INDEX_TTL_SECONDS)
        .sadd(tenantIndex(tenantId), sessionId)
        .expire(tenantIndex(tenantId), INDEX_TTL_SECONDS)
        .exec();
    } catch (err) {
      this.logger.warn(`session cache write failed: ${(err as Error).message}`);
    }
  }

  /** One session (logout, refresh-token reuse, switching company). */
  async evictSession(sessionId: string): Promise<void> {
    await this.evictFrom(() => Promise.resolve([sessionId]));
    await this.bus.revoke({ sessionId });
  }

  /** Every session of a user, in every company (logout everywhere, password reset). */
  async evictUser(userId: string): Promise<void> {
    await this.evictFrom((r) => r.smembers(userIndex(userId)));
    await this.bus.revoke({ userId });
  }

  /** A user's sessions in one company (suspension, removal, role change). */
  async evictUserTenant(userId: string, tenantId: string): Promise<void> {
    await this.evictFrom((r) => r.sinter(userIndex(userId), tenantIndex(tenantId)));
    await this.bus.revoke({ userId, tenantId });
  }

  /** Everyone in a company (renamed company: the name is part of the principal). */
  evictTenant(tenantId: string): Promise<void> {
    return this.evictFrom((r) => r.smembers(tenantIndex(tenantId)));
  }

  private async evictFrom(find: (redis: Redis) => Promise<string[]>): Promise<void> {
    const redis = this.redis;
    if (!redis) return;
    try {
      const sessionIds = await find(redis);
      if (sessionIds.length > 0) await redis.del(...sessionIds.map(entryKey));
    } catch (err) {
      this.logger.error(
        `session cache eviction failed; stale entries expire within ${PRINCIPAL_TTL_SECONDS}s`,
        err as Error,
      );
    }
  }
}
