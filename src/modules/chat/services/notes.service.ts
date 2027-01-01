import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import type { Transaction } from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import { paginate, type Paginated } from '../../../common/pagination/index.js';
import { roleAllows } from '../../../common/permissions/utils/role-allows.js';
import { ChatMessage } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { RealtimeBus } from '../../realtime/realtime-bus.service.js';
import type { ChatRef } from '../../realtime/realtime.types.js';
import type { ListMessagesQuery } from '../schemas/chat.schemas.js';
import type { NoteView } from '../types/notes.types.js';
import { ChatService } from './chat.service.js';

/** An unmatched import carries its importer's id, but someone else wrote it. */
const wrote = (actor: Principal, row: ChatMessage) =>
  row.authorId === actor.userId && (!row.authorName || row.authorMapped);

/** What the staff keeps in view about a shipment or ticket: written here, or moved from its chat. */
@Injectable()
export class NotesService {
  constructor(
    private readonly db: TenantDb,
    private readonly bus: RealtimeBus,
    private readonly audit: AuditService,
    private readonly chats: ChatService,
    @InjectModel(ChatMessage) private readonly messages: typeof ChatMessage,
  ) {}

  list(actor: Principal, chat: ChatRef, query: ListMessagesQuery): Promise<Paginated<NoteView>> {
    return this.run(actor, async (tx) => {
      await this.chats.assertExists(actor, chat, tx);
      const page = await paginate(this.messages, query, {
        where: { ...this.chats.within(actor, chat), isNote: true, archivedAt: null },
        sortMap: { created: 'createdAt' },
        transaction: tx,
      });
      return { items: await this.views(actor, chat, page.items, tx), meta: page.meta };
    });
  }

  async add(actor: Principal, chat: ChatRef, body: string): Promise<NoteView> {
    const note = await this.run(actor, async (tx) => {
      await this.chats.assertExists(actor, chat, tx);
      const row = await this.messages.create(
        { ...this.chats.within(actor, chat), authorId: actor.userId, body, isNote: true },
        { transaction: tx },
      );
      return (await this.views(actor, chat, [row], tx))[0];
    });
    await this.announce(actor, chat, note.id, true);
    return note;
  }

  /** Takes a message out of the conversation. Its author, time and files stay what they were. */
  async moveFromChat(actor: Principal, chat: ChatRef, messageId: string): Promise<NoteView> {
    const note = await this.run(actor, async (tx) => {
      const row = await this.lock(actor, chat, messageId, false, tx);
      await row.update(
        { isNote: true, movedAt: new Date(), movedBy: actor.userId },
        { transaction: tx },
      );
      await this.record(actor, chat, 'note.moved_from_chat', messageId, tx);
      return (await this.views(actor, chat, [row], tx))[0];
    });
    await this.announce(actor, chat, messageId, true);
    return note;
  }

  async moveToChat(actor: Principal, chat: ChatRef, id: string): Promise<void> {
    await this.run(actor, async (tx) => {
      const row = await this.lock(actor, chat, id, true, tx);
      if (!row.movedAt) throw new ApiError(HttpStatus.CONFLICT, 'NOTE_NOT_FROM_CHAT');
      await row.update({ isNote: false, movedAt: null, movedBy: null }, { transaction: tx });
      await this.record(actor, chat, 'note.moved_to_chat', id, tx);
    });
    await this.announce(actor, chat, id, false);
  }

  /** One's own; owner and admin may remove any. */
  async archive(actor: Principal, chat: ChatRef, id: string): Promise<void> {
    await this.run(actor, async (tx) => {
      const row = await this.lock(actor, chat, id, true, tx);
      if (!this.removable(actor, row)) throw new ApiError(HttpStatus.FORBIDDEN, 'NOTE_NOT_YOURS');
      await row.update({ archivedAt: new Date() }, { transaction: tx });
      await this.record(actor, chat, 'note.archived', id, tx);
    });
    await this.announce(actor, chat, id, true);
  }

  private removable(actor: Principal, row: ChatMessage): boolean {
    return wrote(actor, row) || roleAllows(actor.role, 'manageTeam');
  }

  private async lock(
    actor: Principal,
    chat: ChatRef,
    id: string,
    isNote: boolean,
    tx: Transaction,
  ): Promise<ChatMessage> {
    await this.chats.assertExists(actor, chat, tx);
    const row = await this.messages.findOne({
      where: { ...this.chats.within(actor, chat), id, isNote, archivedAt: null },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!row)
      throw new ApiError(HttpStatus.NOT_FOUND, isNote ? 'NOTE_NOT_FOUND' : 'MESSAGE_NOT_FOUND');
    return row;
  }

  private async views(
    actor: Principal,
    chat: ChatRef,
    rows: ChatMessage[],
    tx: Transaction,
  ): Promise<NoteView[]> {
    const messages = await this.chats.views(actor, chat, rows, tx);
    const names = await this.chats.names(
      rows.flatMap((r) => r.movedBy ?? []),
      tx,
    );
    return rows.map((r, i) => ({
      ...messages[i],
      movedBy: names.get(r.movedBy ?? '') ?? null,
      removable: this.removable(actor, r),
    }));
  }

  /** Carries only ids, so the whole team may get it. */
  private announce(actor: Principal, chat: ChatRef, messageId: string, isNote: boolean) {
    return this.bus.emit(actor.tenantId, 'note:changed', { ...chat, messageId, isNote });
  }

  private record(
    actor: Principal,
    chat: ChatRef,
    action: string,
    messageId: string,
    tx: Transaction,
  ): Promise<void> {
    const { tenantId, userId } = actor;
    return this.audit.record(
      { action, tenantId, actorUserId: userId, ...chat, metadata: { messageId } },
      tx,
    );
  }

  private run<T>(actor: Principal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, work);
  }
}
