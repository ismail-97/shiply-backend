import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, QueryTypes, type Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import {
  visibleShipments,
  visibleShipmentsSql,
} from '../../../common/permissions/utils/visible-shipments.js';
import { paginate } from '../../../common/pagination/index.js';
import {
  ChatMessage,
  ChatRead,
  Membership,
  Shipment,
  ShipmentAssignee,
  Ticket,
  User,
  type ChatTarget,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { RealtimeBus } from '../../realtime/realtime-bus.service.js';
import type { ChatRef } from '../../realtime/realtime.types.js';
import type {
  CreateChatFileDto,
  CreateMessageDto,
  ImportMessagesDto,
  ListMessagesQuery,
  SetReplyDto,
} from '../schemas/chat.schemas.js';
import type { ChatFileView, MessagePage, MessageView, ReplyView } from '../types/chat.types.js';
import { ChatFilesService } from './chat-files.service.js';

/** Where each kind of chat lives. The column names go into SQL, so they come only from here. */
/** How much of the answered message a reply carries. */
const QUOTE_CHARS = 160;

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
    private readonly audit: AuditService,
    private readonly files: ChatFilesService,
    @InjectModel(ChatMessage) private readonly messages: typeof ChatMessage,
    @InjectModel(ChatRead) private readonly reads: typeof ChatRead,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    @InjectModel(ShipmentAssignee) private readonly assignees: typeof ShipmentAssignee,
    @InjectModel(Ticket) private readonly tickets: typeof Ticket,
    @InjectModel(User) private readonly users: typeof User,
    @InjectModel(Membership) private readonly memberships: typeof Membership,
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
      const files = await this.files.ofMessages(
        page.items.map((m) => m.id),
        tx,
      );
      const quotes = await this.quotes(actor, page.items, tx);
      return {
        items: page.items.map((m) =>
          this.view(
            chat,
            m,
            names.get(m.authorId)!,
            files.get(m.id),
            quotes.get(m.replyToId ?? ''),
          ),
        ),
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
  async post(actor: Principal, chat: ChatRef, dto: CreateMessageDto): Promise<MessageView> {
    const { body, fileIds, replyToId } = dto;
    await this.files.assertUploaded(actor, chat, fileIds);
    const { message, assigneeIds } = await this.run(actor, async (tx) => {
      await this.assertExists(actor, chat, tx);
      if (replyToId) await this.assertInChat(actor, chat, replyToId, tx);
      const row = await this.messages.create(
        {
          tenantId: actor.tenantId,
          [COLUMNS[chat.targetType].attribute]: chat.targetId,
          authorId: actor.userId,
          body,
          replyToId: replyToId ?? null,
        },
        { transaction: tx },
      );
      await this.files.attach(fileIds, row.id, tx);
      await this.touch(actor, chat, tx);
      const files = await this.files.ofMessages([row.id], tx);
      const quotes = await this.quotes(actor, [row], tx);
      const quote = quotes.get(replyToId ?? '');
      return {
        message: this.view(chat, row, actor.fullName, files.get(row.id), quote),
        assigneeIds: chat.targetType === 'shipment' ? await this.assigneesOf(chat, tx) : null,
      };
    });
    // The event carries the text, so a shipment's goes only to those who may open it.
    if (assigneeIds)
      await this.bus.emitToAssignees(actor.tenantId, 'message:new', message, assigneeIds);
    else await this.bus.emit(actor.tenantId, 'message:new', message);
    return message;
  }

  /** Reserves a row and hands out an upload URL; the file shows once a message carries it. */
  async createFile(
    actor: Principal,
    chat: ChatRef,
    dto: CreateChatFileDto,
  ): Promise<{ id: string; uploadUrl: string }> {
    const row = await this.run(actor, async (tx) => {
      await this.assertExists(actor, chat, tx);
      return this.files.create(actor, chat, dto, tx);
    });
    return { id: row.id, uploadUrl: await this.files.uploadUrl(row) };
  }

  /** Adds a record's history from another app, once, keeping each sender and time. */
  async importMessages(
    actor: Principal,
    chat: ChatRef,
    messages: ImportMessagesDto['messages'],
  ): Promise<{ imported: number }> {
    const { attribute } = COLUMNS[chat.targetType];
    await this.files.assertUploaded(
      actor,
      chat,
      messages.flatMap((m) => m.fileIds),
    );
    await this.run(actor, async (tx) => {
      await this.assertExists(actor, chat, tx);
      const earlier = await this.messages.count({
        where: {
          tenantId: actor.tenantId,
          [attribute]: chat.targetId,
          authorName: { [Op.ne]: null },
        },
        transaction: tx,
      });
      if (earlier) throw new ApiError(HttpStatus.CONFLICT, 'CHAT_ALREADY_IMPORTED');
      const senders = await this.assertStaff(actor, messages, tx);
      // Ids come first so a reply can name its message; one INSERT checks the links at its end.
      const ids = messages.map(() => randomUUID());
      await this.messages.bulkCreate(
        messages.map((m, index) => ({
          id: ids[index],
          replyToId: m.replyTo === undefined ? null : ids[m.replyTo],
          tenantId: actor.tenantId,
          [attribute]: chat.targetId,
          authorId: m.userId ?? actor.userId,
          authorName: m.author,
          authorMapped: !!m.userId,
          body: m.body,
          // Exports stop at the minute; the milliseconds keep the order within it.
          createdAt: new Date(Math.floor(Date.parse(m.sentAt) / 60_000) * 60_000 + index),
        })),
        { transaction: tx },
      );
      for (const [index, m] of messages.entries()) {
        await this.files.attach(m.fileIds, ids[index], tx);
      }
      await this.audit.record(
        {
          action: 'chat.imported',
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          targetType: chat.targetType,
          targetId: chat.targetId,
          metadata: {
            messages: messages.length,
            senders,
            replies: messages.filter((m) => m.replyTo !== undefined).length,
            files: messages.reduce((sum, m) => sum + m.fileIds.length, 0),
          },
        },
        tx,
      );
      await this.touch(actor, chat, tx);
    });
    return { imported: messages.length };
  }

  /** Fixes a chat that was imported without its replies: links a message to the one it answers. */
  async setReply(
    actor: Principal,
    chat: ChatRef,
    messageId: string,
    dto: SetReplyDto,
  ): Promise<MessageView> {
    const { attribute } = COLUMNS[chat.targetType];
    return this.run(actor, async (tx) => {
      await this.assertExists(actor, chat, tx);
      const row = await this.messages.findOne({
        where: { id: messageId, tenantId: actor.tenantId, [attribute]: chat.targetId },
        transaction: tx,
      });
      if (!row) throw new ApiError(HttpStatus.NOT_FOUND, 'MESSAGE_NOT_FOUND');
      if (!row.authorName) throw new ApiError(HttpStatus.CONFLICT, 'MESSAGE_NOT_IMPORTED');
      if (dto.replyToId) {
        const target = await this.messages.findOne({
          where: { id: dto.replyToId, tenantId: actor.tenantId, [attribute]: chat.targetId },
          transaction: tx,
        });
        if (!target) throw new ApiError(HttpStatus.NOT_FOUND, 'REPLY_TARGET_NOT_FOUND');
        // Earlier only, as in the import: it keeps the links from ever forming a loop.
        if (target.createdAt >= row.createdAt) {
          throw new ApiError(HttpStatus.BAD_REQUEST, 'IMPORT_INVALID_REPLY');
        }
      }
      await row.update({ replyToId: dto.replyToId }, { transaction: tx });
      await this.audit.record(
        {
          action: 'chat.reply_linked',
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          targetType: chat.targetType,
          targetId: chat.targetId,
          metadata: { messageId, replyToId: dto.replyToId },
        },
        tx,
      );
      const names = await this.names([row.authorId], tx);
      const files = await this.files.ofMessages([row.id], tx);
      const quotes = await this.quotes(actor, [row], tx);
      return this.view(
        chat,
        row,
        names.get(row.authorId)!,
        files.get(row.id),
        quotes.get(row.replyToId ?? ''),
      );
    });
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
    const scope = targetType === 'shipment' ? visibleShipmentsSql(actor, 'm.shipment_id') : '';
    return this.run(actor, async (tx) => {
      const rows = await this.sequelize.query<{ id: string; unread: number }>(
        `SELECT m.${column} AS id, count(*)::int AS unread
         FROM chat_messages m
         LEFT JOIN chat_reads r ON r.${column} = m.${column} AND r.user_id = :userId
         WHERE m.tenant_id = :tenantId AND m.${column} IN (:ids) AND m.author_id <> :userId
           AND (r.last_read_at IS NULL OR m.created_at > r.last_read_at)
           ${scope}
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
    const where = { id: chat.targetId, tenantId: actor.tenantId };
    const query = { attributes: ['id'], transaction: tx };
    const found =
      chat.targetType === 'shipment'
        ? await this.shipments.findOne({
            ...query,
            where: { [Op.and]: [where, visibleShipments(actor)] },
          })
        : await this.tickets.findOne({ ...query, where });
    if (!found) throw new ApiError(HttpStatus.NOT_FOUND, COLUMNS[chat.targetType].missing);
  }

  private async assigneesOf(chat: ChatRef, tx: Transaction): Promise<string[]> {
    const rows = await this.assignees.findAll({
      where: { shipmentId: chat.targetId },
      attributes: ['userId'],
      transaction: tx,
    });
    return rows.map((r) => r.userId);
  }

  /** A reply may only answer a message of the same chat. */
  private async assertInChat(
    actor: Principal,
    chat: ChatRef,
    messageId: string,
    tx: Transaction,
  ): Promise<void> {
    const found = await this.messages.count({
      where: {
        id: messageId,
        tenantId: actor.tenantId,
        [COLUMNS[chat.targetType].attribute]: chat.targetId,
      },
      transaction: tx,
    });
    if (!found) throw new ApiError(HttpStatus.NOT_FOUND, 'REPLY_TARGET_NOT_FOUND');
  }

  /** The messages these ones answer, by id. They may be older than the page being shown. */
  private async quotes(
    actor: Principal,
    rows: ChatMessage[],
    tx: Transaction,
  ): Promise<Map<string, ReplyView>> {
    const ids = [...new Set(rows.flatMap((m) => m.replyToId ?? []))];
    if (!ids.length) return new Map();
    const answered = await this.messages.findAll({
      where: { id: ids, tenantId: actor.tenantId },
      transaction: tx,
    });
    const names = await this.names(
      answered.map((m) => m.authorId),
      tx,
    );
    const files = await this.files.ofMessages(ids, tx);
    return new Map(
      answered.map((m) => [
        m.id,
        {
          id: m.id,
          author: m.authorMapped
            ? names.get(m.authorId)!
            : (m.authorName ?? names.get(m.authorId)!),
          body: m.body.slice(0, QUOTE_CHARS),
          files: files.get(m.id)?.length ?? 0,
          thumbnail:
            files.get(m.id)?.find((f) => f.contentType.startsWith('image/'))?.previewUrl ?? null,
        },
      ]),
    );
  }

  private async names(ids: string[], tx: Transaction): Promise<Map<string, string>> {
    const users = await this.users.findAll({
      where: { id: [...new Set(ids)] },
      attributes: ['id', 'fullName'],
      transaction: tx,
    });
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  /** Only this company's team can be named as a sender: customers never take part in chats. */
  private async assertStaff(
    actor: Principal,
    messages: ImportMessagesDto['messages'],
    tx: Transaction,
  ): Promise<string[]> {
    const ids = [...new Set(messages.flatMap((m) => m.userId ?? []))];
    if (!ids.length) return ids;
    const found = await this.memberships.count({
      where: { tenantId: actor.tenantId, userId: ids, role: { [Op.ne]: 'customer' } },
      transaction: tx,
    });
    if (found !== ids.length) throw new ApiError(HttpStatus.BAD_REQUEST, 'IMPORT_UNKNOWN_SENDER');
    return ids;
  }

  private view(
    chat: ChatRef,
    row: ChatMessage,
    name: string,
    files: ChatFileView[] = [],
    replyTo?: ReplyView,
  ): MessageView {
    return {
      ...chat,
      id: row.id,
      body: row.body,
      files,
      imported: !!row.authorName,
      mapped: row.authorMapped,
      // A matched sender shows under their account's name.
      author: { id: row.authorId, name: row.authorMapped ? name : (row.authorName ?? name) },
      replyTo: replyTo ?? null,
      createdAt: row.createdAt,
    };
  }

  private run<T>(actor: Principal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, work);
  }
}
