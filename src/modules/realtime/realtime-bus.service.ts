import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { Subject } from 'rxjs';
import { REDIS_CLIENT } from '../redis/constants/redis.constants.js';
import type { ChatRef, RealtimeMessage } from './realtime.types.js';

const CHANNEL = 'shiply:realtime';

/**
 * Carries events and revocations between instances over Redis pub/sub. Publishing never fails a
 * request: a lost event only means someone's screen refreshes later.
 */
@Injectable()
export class RealtimeBus implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RealtimeBus.name);
  private readonly incoming = new Subject<RealtimeMessage>();
  /** A subscribed connection can run no other command, so it needs its own. */
  private subscriber?: Redis;
  readonly messages = this.incoming.asObservable();

  /** `null` when Redis is not configured: events stay inside this process (single instance). */
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis | null) {}

  async onModuleInit(): Promise<void> {
    if (!this.redis) return;
    this.subscriber = this.redis.duplicate({
      maxRetriesPerRequest: null,
      commandTimeout: undefined,
    });
    this.subscriber.on('error', (err) => this.logger.warn(`realtime subscriber: ${err.message}`));
    this.subscriber.on('message', (_channel, raw) => {
      this.incoming.next(JSON.parse(raw) as RealtimeMessage);
    });
    await this.subscriber
      .subscribe(CHANNEL)
      .catch((err: Error) => this.logger.warn(`realtime subscribe failed: ${err.message}`));
  }

  onApplicationShutdown(): void {
    this.subscriber?.disconnect();
  }

  /** Everyone signed in to the company, or only those viewing one chat. */
  emit(tenantId: string, name: string, data: unknown, chat?: ChatRef): Promise<void> {
    return this.publish({ kind: 'event', tenantId, chat, name, data });
  }

  /** For events about a shipment that say more than its id. */
  emitToAssignees(
    tenantId: string,
    name: string,
    data: unknown,
    assigneeIds: string[],
  ): Promise<void> {
    return this.publish({ kind: 'event', tenantId, assigneeIds, name, data });
  }

  /** After the assignees of one or more shipments change to the same people. */
  restrictChats(tenantId: string, chats: ChatRef[], assigneeIds: string[]): Promise<void> {
    return this.publish({ kind: 'restrict', tenantId, chats, assigneeIds });
  }

  revoke(who: { sessionId?: string; userId?: string; tenantId?: string }): Promise<void> {
    return this.publish({ kind: 'revoke', ...who });
  }

  private async publish(message: RealtimeMessage): Promise<void> {
    if (!this.redis) {
      this.incoming.next(message);
      return;
    }
    try {
      await this.redis.publish(CHANNEL, JSON.stringify(message));
    } catch (err) {
      this.logger.warn(`realtime publish failed: ${(err as Error).message}`);
    }
  }
}
