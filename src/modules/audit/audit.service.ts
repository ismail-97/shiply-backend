import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import type { Transaction } from 'sequelize';
import type { ClientMeta } from '../../common/client-meta.js';
import { AuditLog } from '../../database/models/index.js';

export interface AuditEvent {
  action: string;
  tenantId?: string | null;
  actorUserId?: string | null;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
  meta?: ClientMeta;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(@InjectModel(AuditLog) private readonly logs: typeof AuditLog) {}

  /**
   * Append an audit entry. Never throws: an audit-store hiccup must not turn a successful login into a 500
   * (or let an attacker probe by making it fail). Failures are logged loudly instead.
   * Never put secrets (passwords, tokens) in `metadata`.
   */
  record(event: AuditEvent, transaction?: Transaction): Promise<void> {
    return this.recordAll([event], transaction);
  }

  /** Several entries in one insert, with the same guarantees as `record`. */
  async recordAll(events: AuditEvent[], transaction?: Transaction): Promise<void> {
    if (!events.length) return;
    try {
      await this.logs.bulkCreate(
        events.map((event) => ({
          tenantId: event.tenantId ?? null,
          actorUserId: event.actorUserId ?? null,
          action: event.action,
          targetType: event.targetType ?? null,
          targetId: event.targetId ?? null,
          ip: event.meta?.ip ?? null,
          userAgent: event.meta?.userAgent ?? null,
          metadata: event.metadata ?? {},
        })),
        // returning:false is required: INSERT..RETURNING also applies the SELECT policy, which hides
        // rows without a tenant (pre-login events) and would make the insert fail.
        { transaction, returning: false },
      );
    } catch (err) {
      this.logger.error(`Failed to write audit log "${events[0].action}"`, err as Error);
    }
  }
}
