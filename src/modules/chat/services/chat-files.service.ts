import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction } from 'sequelize';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import { visibleShipments } from '../../../common/permissions/utils/visible-shipments.js';
import { ChatFile, Shipment } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { ChatRef } from '../../realtime/realtime.types.js';
import { StorageService } from '../../storage/storage.service.js';
import type { CreateChatFileDto } from '../schemas/chat.schemas.js';
import type { ChatFileView } from '../types/chat.types.js';

/** Long enough to watch a video in a chat left open. */
const PREVIEW_SECONDS = 3600;
const SHOWN_IN_PLACE = /^(image|video|audio)\//;
/** What a browser can show in its own window without running anything. */
const OPENS_IN_BROWSER = /^(image|video|audio)\/|^application\/pdf$/;

/** The files sent in chats. ChatService decides who may reach which chat. */
@Injectable()
export class ChatFilesService {
  constructor(
    private readonly db: TenantDb,
    private readonly storage: StorageService,
    @InjectModel(ChatFile) private readonly files: typeof ChatFile,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
  ) {}

  create(
    actor: Principal,
    chat: ChatRef,
    dto: CreateChatFileDto,
    tx: Transaction,
  ): Promise<ChatFile> {
    return this.files.create(
      {
        tenantId: actor.tenantId,
        [`${chat.targetType}Id`]: chat.targetId,
        ...dto,
        storageKey: `${actor.tenantId}/chat/${chat.targetId}/${randomUUID()}`,
        createdBy: actor.userId,
      },
      { transaction: tx },
    );
  }

  uploadUrl(row: ChatFile): Promise<string> {
    return this.storage.uploadUrl(row.storageKey, row.contentType, row.size);
  }

  /** Only the caller's own unsent uploads to this chat, and only once storage has the bytes. */
  async assertUploaded(actor: Principal, chat: ChatRef, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const rows = await this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, (tx) =>
      this.files.findAll({
        where: {
          id: ids,
          tenantId: actor.tenantId,
          [`${chat.targetType}Id`]: chat.targetId,
          createdBy: actor.userId,
          messageId: null,
        },
        transaction: tx,
      }),
    );
    if (rows.length !== new Set(ids).size)
      throw new ApiError(HttpStatus.NOT_FOUND, 'CHAT_FILE_NOT_FOUND');
    // Outside the transaction: storage must not hold a database connection.
    const sizes = await Promise.all(rows.map((r) => this.storage.sizeOf(r.storageKey)));
    if (rows.some((r, i) => sizes[i] !== r.size))
      throw new ApiError(HttpStatus.CONFLICT, 'UPLOAD_INCOMPLETE');
  }

  async attach(ids: string[], messageId: string, tx: Transaction): Promise<void> {
    if (!ids.length) return;
    const [sent] = await this.files.update(
      { messageId },
      { where: { id: ids, messageId: null }, transaction: tx },
    );
    // Another message took one of them in the meantime.
    if (sent !== new Set(ids).size) throw new ApiError(HttpStatus.NOT_FOUND, 'CHAT_FILE_NOT_FOUND');
  }

  async ofMessages(messageIds: string[], tx: Transaction): Promise<Map<string, ChatFileView[]>> {
    const rows = messageIds.length
      ? await this.files.findAll({
          where: { messageId: messageIds },
          order: [['createdAt', 'ASC']],
          transaction: tx,
        })
      : [];
    const views = await Promise.all(rows.map((r) => this.view(r)));
    const byMessage = new Map<string, ChatFileView[]>();
    rows.forEach((r, i) => {
      byMessage.set(r.messageId!, [...(byMessage.get(r.messageId!) ?? []), views[i]]);
    });
    return byMessage;
  }

  async url(actor: Principal, id: string, inline = false): Promise<{ url: string }> {
    const row = await this.db.run(
      { tenantId: actor.tenantId, userId: actor.userId },
      async (tx) => {
        const { tenantId } = actor;
        const file = await this.files.findOne({ where: { id, tenantId }, transaction: tx });
        if (!file?.shipmentId) return file;
        const visible = await this.shipments.count({
          where: { [Op.and]: [{ id: file.shipmentId, tenantId }, visibleShipments(actor)] },
          transaction: tx,
        });
        return visible ? file : null;
      },
    );
    if (!row?.messageId) throw new ApiError(HttpStatus.NOT_FOUND, 'CHAT_FILE_NOT_FOUND');
    const show = inline && OPENS_IN_BROWSER.test(row.contentType);
    return {
      url: show
        ? await this.storage.downloadUrl(row.storageKey, row.fileName)
        : await this.storage.saveUrl(row.storageKey, row.fileName),
    };
  }

  private async view(r: ChatFile): Promise<ChatFileView> {
    return {
      id: r.id,
      fileName: r.fileName,
      contentType: r.contentType,
      size: r.size,
      previewUrl: SHOWN_IN_PLACE.test(r.contentType)
        ? await this.storage.downloadUrl(r.storageKey, r.fileName, PREVIEW_SECONDS)
        : null,
    };
  }
}
