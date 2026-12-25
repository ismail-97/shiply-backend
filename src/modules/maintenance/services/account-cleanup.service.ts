import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { QueryTypes } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import type { Redis } from 'ioredis';
import { AuditService } from '../../audit/audit.service.js';
import type { Env } from '../../../config/env.js';
import { REDIS_CLIENT } from '../../redis/constants/redis.constants.js';

const RUN_EVERY_MS = 3_600_000;
const LOCK_KEY = 'lock:purge-unverified';
const LOCK_TTL_SECONDS = 3000; // shorter than the interval, so a crashed holder never blocks the next run

/**
 * Removes accounts that never verified their email, together with the empty company they created. This
 * ends squatting on someone else's address. Several instances may run: a Redis lock lets one do the work.
 */
@Injectable()
export class AccountCleanupService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AccountCleanupService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly sequelize: Sequelize,
    private readonly audit: AuditService,
    /** `null` when Redis is not configured: no lock, which is safe with a single instance. */
    @Inject(REDIS_CLIENT) private readonly redis: Redis | null,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('CLEANUP_ENABLED', { infer: true })) return;
    this.timer = setInterval(() => void this.runLocked(), RUN_EVERY_MS);
    this.timer.unref();
    void this.runLocked();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  /** Deletes unverified accounts older than the configured age. Returns what was removed. */
  async purgeUnverified(now = new Date()): Promise<{ users: number; tenants: number }> {
    const days = this.config.get('UNVERIFIED_ACCOUNT_TTL_DAYS', { infer: true });
    const before = new Date(now.getTime() - days * 86_400_000);
    const [row] = await this.sequelize.query<{ users_deleted: string; tenants_deleted: string }>(
      'SELECT * FROM purge_unverified_accounts(:before, NULL)',
      { replacements: { before }, type: QueryTypes.SELECT },
    );
    const result = { users: Number(row.users_deleted), tenants: Number(row.tenants_deleted) };
    if (result.users > 0) {
      await this.audit.record({ action: 'maintenance.unverified_purged', metadata: result });
    }
    return result;
  }

  private async runLocked(): Promise<void> {
    try {
      if (this.redis) {
        const got = await this.redis.set(LOCK_KEY, '1', 'EX', LOCK_TTL_SECONDS, 'NX');
        if (got !== 'OK') return;
      }
      await this.purgeUnverified();
    } catch (err) {
      this.logger.error('purging unverified accounts failed', err as Error);
    }
  }
}
