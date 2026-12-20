import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { QueryTypes, type Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../common/api-error.js';
import { paginate } from '../../common/pagination/index.js';
import {
  ChatMessage,
  ChatRead,
  Shipment,
  Ticket,
  User,
  type ChatTarget,
} from '../../database/models/index.js';
import { TenantDb } from '../../database/tenant-db.service.js';
import { RealtimeBus } from '../../realtime/realtime-bus.service.js';
import type { ChatRef } from '../../realtime/realtime.types.js';
import type { ListMessagesQuery } from '../schemas/chat.schemas.js';
import type { MessagePage, MessageView } from '../types/chat.types.js';

/** Where each kind of chat lives. The column names go into SQL, so they come only from here. */
const COLUMNS = {
  shipment: { attribute: 'shipmentId', column: 'shipment_id', missing: 'SHIPMENT_NOT_FOUND' },
  ticket: { attribute: 'ticketId', column: 'ticket_id', missing: 'TICKET_NOT_FOUND' },
} as const;

/** The staff's internal conversation about a shipment or a ticket. Customers never reach this. */
@Injectable()
export class ChatService {
  constructor(
    private readonly db: TenantDb,
    private readonly sequelize: Sequelize,
    private readonly bus: RealtimeBus,
    @InjectModel(ChatMessage) private readonly messages: typeof ChatMessage,
    @InjectModel(ChatRead) private readonly reads: typeof ChatRead,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    @InjectModel(Ticket) private readonly tickets: typeof Ticket,
    @InjectModel(User) private readonly users: typeof User,
  ) {}

  list(actor: Principal, chat: ChatRef, query: ListMessagesQuery): Promise<MessagePage> {
    const { attribute } = COLUMNS[chat.targetType];
    return this.run(actor, async (tx) => {
      await this.assertExists(actor, chat, tx);
      const page = await paginate(this.messages, query, {
        where: { tenantId: actor.tenantId, [attribute]: chat.targetId },
        sortMap: { created: 'createdAt' },
        transaction: tx,
      });
      const reads = await this.reads.findAll({
        where: { [attribute]: chat.targetId },
        transaction: tx,
      });
      const names = await this.names(
        [...page.items.map((m) => m.authorId), ...reads.map((r) => r.userId)],
        tx,
      );
      return {
        items: page.items.map((m) => this.view(chat, m, names.get(m.authorId)!)),
        meta: page.meta,
        reads: reads.map((r) => ({
          userId: r.userId,
          name: names.get(r.userId)!,
          lastReadAt: r.lastReadAt,
        })),
      };
    });
  }

  /** Writing in a chat also counts as having read it. */
  async post(actor: Principal, chat: ChatRef, body: string): Promise<MessageView> {
    const message = await this.run(actor, async (tx) => {
      await this.assertExists(actor, chat, tx);
      const row = await this.messages.create(
        {
          tenantId: actor.tenantId,
          [COLUMNS[chat.targetType].attribute]: chat.targetId,
          authorId: actor.userId,
          body,
        },
        { transaction: tx },
      );
      await this.touch(actor, chat, tx);
      return this.view(chat, row, actor.fullName);
    });
    await this.bus.emit(actor.tenantId, 'message:new', message);
    return message;
  }

  async markRead(actor: Principal, chat: ChatRef): Promise<void> {
    const at = await this.run(actor, async (tx) => {
      await this.assertExists(actor, chat, tx);
      return this.touch(actor, chat, tx);
    });
    const data = { ...chat, userId: actor.userId, name: actor.fullName, lastReadAt: at };
    await this.bus.emit(actor.tenantId, 'message:read', data, chat);
  }

  /** Messages from others that the caller has not read, per record. Zeroes are left out. */
  unread(actor: Principal, targetType: ChatTarget, ids: string[]): Promise<Record<string, number>> {
    const { column } = COLUMNS[targetType];
    return this.run(actor, async (tx) => {
      const rows = await this.sequelize.query<{ id: string; unread: number }>(
        `SELECT m.${column} AS id, count(*)::int AS unread
         FROM chat_messages m
         LEFT JOIN chat_reads r ON r.${column} = m.${column} AND r.user_id = :userId
         WHERE m.tenant_id = :tenantId AND m.${column} IN (:ids) AND m.author_id <> :userId
           AND (r.last_read_at IS NULL OR m.created_at > r.last_read_at)
         GROUP BY m.${column}`,
        {
          replacements: { tenantId: actor.tenantId, userId: actor.userId, ids },
          type: QueryTypes.SELECT,
          transaction: tx,
        },
      );
      return Object.fromEntries(rows.map((r) => [r.id, r.unread]));
    });
  }

  /** The database clock, so it compares exactly with message times. */
  private async touch(actor: Principal, chat: ChatRef, tx: Transaction): Promise<Date> {
    const { column } = COLUMNS[chat.targetType];
    const [row] = await this.sequelize.query<{ at: Date }>(
      `INSERT INTO chat_reads (tenant_id, ${column}, user_id, last_read_at)
       VALUES (:tenantId, :targetId, :userId, clock_timestamp())
       ON CONFLICT (${column}, user_id) DO UPDATE SET last_read_at = EXCLUDED.last_read_at
       RETURNING last_read_at AS at`,
      {
        replacements: { tenantId: actor.tenantId, targetId: chat.targetId, userId: actor.userId },
        type: QueryTypes.SELECT,
        transaction: tx,
      },
    );
    return row.at;
  }

  private async assertExists(actor: Principal, chat: ChatRef, tx: Transaction): Promise<void> {
    const query = {
      where: { id: chat.targetId, tenantId: actor.tenantId },
      attributes: ['id'],
      transaction: tx,
    };
    const found =
      chat.targetType === 'shipment'
        ? await this.shipments.findOne(query)
        : await this.tickets.findOne(query);
    if (!found) throw new ApiError(HttpStatus.NOT_FOUND, COLUMNS[chat.targetType].missing);
  }

  private async names(ids: string[], tx: Transaction): Promise<Map<string, string>> {
    const users = await this.users.findAll({
      where: { id: [...new Set(ids)] },
      attributes: ['id', 'fullName'],
      transaction: tx,
    });
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  private view(chat: ChatRef, row: ChatMessage, name: string): MessageView {
    return {
      ...chat,
      id: row.id,
      body: row.body,
      author: { id: row.authorId, name },
      createdAt: row.createdAt,
    };
  }

  private run<T>(actor: Principal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, work);
  }
}
