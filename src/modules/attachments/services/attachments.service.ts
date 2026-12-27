import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type ModelStatic, type Transaction } from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError, type ErrorCode } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { paginate, type Paginated } from '../../../common/pagination/index.js';
import type { Ability } from '../../../common/permissions/types/ability.types.js';
import { visibleShipments } from '../../../common/permissions/utils/visible-shipments.js';
import { roleAllows } from '../../../common/permissions/utils/role-allows.js';
import {
  Attachment,
  Customer,
  Payment,
  Shipment,
  Ticket,
  Traveler,
  User,
  type AttachmentTarget,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { StorageService } from '../../storage/storage.service.js';
import type {
  CreateAttachmentDto,
  FinishRotationDto,
  LegPicturesQuery,
  StartRotationDto,
  UpdateAttachmentDto,
  ListAttachmentsQuery,
  PortalFilesQuery,
} from '../schemas/attachments.schemas.js';
import type { AttachmentView, LegPictureView, PortalFileView } from '../types/attachments.types.js';
import { nameForType } from '../utils/name-for-type.js';

const MAX_PER_TARGET = 50;
/** Long enough for a list on screen to finish loading its images. */
const PREVIEW_SECONDS = 300;

/** Who may see and change the files of each kind of record. */
const TARGETS: Record<AttachmentTarget, { ability: Ability; notFound: ErrorCode }> = {
  shipment: { ability: 'operate', notFound: 'SHIPMENT_NOT_FOUND' },
  ticket: { ability: 'operate', notFound: 'TICKET_NOT_FOUND' },
  // Passport scans.
  traveler: { ability: 'manageMasterData', notFound: 'TRAVELER_NOT_FOUND' },
  payment: { ability: 'viewMoney', notFound: 'PAYMENT_NOT_FOUND' },
};

@Injectable()
export class AttachmentsService {
  private readonly logger = new Logger(AttachmentsService.name);

  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    @InjectModel(Attachment) private readonly attachments: typeof Attachment,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    @InjectModel(Ticket) private readonly tickets: typeof Ticket,
    @InjectModel(Traveler) private readonly travelers: typeof Traveler,
    @InjectModel(Payment) private readonly payments: typeof Payment,
    @InjectModel(User) private readonly users: typeof User,
  ) {}

  list(actor: Principal, query: ListAttachmentsQuery): Promise<Paginated<AttachmentView>> {
    const { targetType, targetId } = query;
    this.assertAllowed(actor, targetType);
    return this.run(actor, async (tx) => {
      await this.assertOwnerExists(actor, targetType, targetId, tx);
      const page = await paginate(this.attachments, query, {
        where: {
          tenantId: actor.tenantId,
          [`${targetType}Id`]: targetId,
          uploadedAt: { [Op.ne]: null },
          archivedAt: null,
        },
        sortMap: { created: 'createdAt' },
        transaction: tx,
      });
      return { items: await this.toViews(page.items, tx), meta: page.meta };
    });
  }

  /** The pictures of every shipment on a ticket leg that the caller may open, shipment by shipment. */
  legPictures(actor: Principal, query: LegPicturesQuery): Promise<Paginated<LegPictureView>> {
    const { tenantId } = actor;
    return this.run(actor, async (tx) => {
      // One live shipment per customer per leg, so these are few.
      const shipments = await this.shipments.findAll({
        where: {
          [Op.and]: [
            { ticketLegId: query.ticketLegId, tenantId, archivedAt: null },
            visibleShipments(actor),
          ],
        },
        attributes: ['id'],
        include: [{ model: Customer, attributes: ['name'] }],
        transaction: tx,
      });
      const nameOf = new Map(shipments.map((s) => [s.id, s.customer.name]));
      const page = await paginate(this.attachments, query, {
        where: {
          tenantId,
          shipmentId: [...nameOf.keys()],
          contentType: { [Op.startsWith]: 'image/' },
          uploadedAt: { [Op.ne]: null },
          archivedAt: null,
        },
        fallbackOrder: [
          ['shipmentId', 'ASC'],
          ['createdAt', 'ASC'],
        ],
        transaction: tx,
      });
      const views = await this.toViews(page.items, tx);
      const items = views.map((v) => ({ ...v, customerName: nameOf.get(v.targetId)! }));
      return { items, meta: page.meta };
    });
  }

  /** Reserves a row and hands out an upload URL; the file counts once `complete` sees it. */
  async create(
    actor: Principal,
    dto: CreateAttachmentDto,
  ): Promise<{ id: string; uploadUrl: string }> {
    const { targetType, targetId, fileName, contentType, size, sentBy, sentAt } = dto;
    this.assertAllowed(actor, targetType);
    // Names and times come from the caller, as in a chat import: not for everyone.
    if ((sentBy || sentAt) && !roleAllows(actor.role, 'importData'))
      throw new ApiError(HttpStatus.FORBIDDEN, 'IMPORT_NOT_ALLOWED');
    const row = await this.run(actor, async (tx) => {
      const { tenantId } = actor;
      await this.assertOwnerExists(actor, targetType, targetId, tx);
      const held = await this.attachments.count({
        where: {
          tenantId,
          [`${targetType}Id`]: targetId,
          uploadedAt: { [Op.ne]: null },
          archivedAt: null,
        },
        transaction: tx,
      });
      if (held >= MAX_PER_TARGET) throw new ApiError(HttpStatus.CONFLICT, 'TOO_MANY_FILES');
      return this.attachments.create(
        {
          tenantId,
          targetType,
          [`${targetType}Id`]: targetId,
          fileName,
          contentType,
          size,
          storageKey: `${tenantId}/${targetType}/${targetId}/${randomUUID()}`,
          createdBy: actor.userId,
          sentBy: sentBy ?? null,
          sentAt: sentAt ? new Date(sentAt) : null,
        },
        { transaction: tx },
      );
    });
    return {
      id: row.id,
      uploadUrl: await this.storage.uploadUrl(row.storageKey, contentType, size),
    };
  }

  async complete(actor: Principal, id: string, meta: ClientMeta): Promise<AttachmentView> {
    const row = await this.run(actor, (tx) => this.mustFind(actor, id, tx));
    // Outside the transaction: storage must not hold a database connection.
    if ((await this.storage.sizeOf(row.storageKey)) !== row.size)
      throw new ApiError(HttpStatus.CONFLICT, 'UPLOAD_INCOMPLETE');
    const view = await this.run(actor, async (tx) => {
      if (!row.uploadedAt) await row.update({ uploadedAt: new Date() }, { transaction: tx });
      return (await this.toViews([row], tx))[0];
    });
    await this.record(actor, 'attachment.added', row, meta);
    return view;
  }

  async url(actor: Principal, id: string, inline = false): Promise<{ url: string }> {
    const row = await this.run(actor, (tx) => this.mustFind(actor, id, tx));
    if (!row.uploadedAt) throw new ApiError(HttpStatus.NOT_FOUND, 'ATTACHMENT_NOT_FOUND');
    return { url: await this.openOrSave(row, inline) };
  }

  async update(
    actor: Principal,
    id: string,
    dto: UpdateAttachmentDto,
    meta: ClientMeta,
  ): Promise<AttachmentView> {
    const { shared, pieces } = dto;
    const { row, view } = await this.run(actor, async (tx) => {
      const found = await this.mustFind(actor, id, tx);
      if (shared !== undefined && found.targetType !== 'shipment')
        throw new ApiError(HttpStatus.CONFLICT, 'FILE_NOT_SHAREABLE');
      await found.update(
        { ...(shared !== undefined && { shared }), ...(pieces !== undefined && { pieces }) },
        { transaction: tx },
      );
      return { row: found, view: (await this.toViews([found], tx))[0] };
    });
    if (shared !== undefined)
      await this.record(actor, shared ? 'attachment.shared' : 'attachment.unshared', row, meta);
    if (pieces !== undefined) await this.record(actor, 'attachment.pieces_set', row, meta);
    return view;
  }

  /** Hands out an upload URL for a turned copy; the picture changes once `finishRotation` sees it. */
  async startRotation(
    actor: Principal,
    id: string,
    dto: StartRotationDto,
  ): Promise<{ uploadId: string; uploadUrl: string }> {
    const row = await this.run(actor, (tx) => this.mustFindImage(actor, id, tx));
    const uploadId = randomUUID();
    const key = this.rotationKey(row, uploadId);
    return { uploadId, uploadUrl: await this.storage.uploadUrl(key, dto.contentType, dto.size) };
  }

  /** Puts the turned copy in place of the picture, then deletes the old one from storage. */
  async finishRotation(
    actor: Principal,
    id: string,
    { uploadId, contentType }: FinishRotationDto,
    meta: ClientMeta,
  ): Promise<AttachmentView> {
    const seen = await this.run(actor, (tx) => this.mustFindImage(actor, id, tx));
    const storageKey = this.rotationKey(seen, uploadId);
    const size = await this.storage.sizeOf(storageKey);
    if (!size) throw new ApiError(HttpStatus.CONFLICT, 'UPLOAD_INCOMPLETE');
    const { row, old, view } = await this.run(actor, async (tx) => {
      const found = await this.mustFindImage(actor, id, tx, true);
      const before = found.storageKey;
      const fileName = nameForType(found.fileName, found.contentType, contentType);
      await found.update({ storageKey, size, contentType, fileName }, { transaction: tx });
      return { row: found, old: before, view: (await this.toViews([found], tx))[0] };
    });
    // The same request sent twice finds its own copy already in place.
    if (old === storageKey) return view;
    await this.discard(old);
    await this.record(actor, 'attachment.rotated', row, meta);
    return view;
  }

  /** Deletes the file for good. Storage goes first: if it fails, the file is still listed to retry. */
  async remove(actor: Principal, id: string, meta: ClientMeta): Promise<void> {
    const seen = await this.run(actor, (tx) => this.mustFind(actor, id, tx));
    await this.storage.delete(seen.storageKey);
    const row = await this.run(actor, async (tx) => {
      const found = await this.mustFind(actor, id, tx, true);
      await found.destroy({ transaction: tx });
      return found;
    });
    // Someone turned the picture in the meantime.
    if (row.storageKey !== seen.storageKey) await this.discard(row.storageKey);
    await this.record(actor, 'attachment.deleted', row, meta);
  }

  portalList(
    actor: Principal,
    shipmentId: string,
    query: PortalFilesQuery,
  ): Promise<Paginated<PortalFileView>> {
    return this.run(actor, async (tx) => {
      await this.assertOwnShipment(actor, shipmentId, tx);
      const page = await paginate(this.attachments, query, {
        where: this.portalScope(actor, shipmentId),
        sortMap: { created: 'createdAt' },
        transaction: tx,
      });
      const items = await Promise.all(page.items.map((r) => this.fileOf(r)));
      return { items, meta: page.meta };
    });
  }

  async portalUrl(
    actor: Principal,
    shipmentId: string,
    id: string,
    inline = false,
  ): Promise<{ url: string }> {
    const row = await this.run(actor, async (tx) => {
      await this.assertOwnShipment(actor, shipmentId, tx);
      return this.attachments.findOne({
        where: { ...this.portalScope(actor, shipmentId), id },
        transaction: tx,
      });
    });
    if (!row) throw new ApiError(HttpStatus.NOT_FOUND, 'ATTACHMENT_NOT_FOUND');
    return { url: await this.openOrSave(row, inline) };
  }

  /** Every type allowed here (pictures and PDF) is safe to show in the browser. */
  private openOrSave(row: Attachment, inline: boolean): Promise<string> {
    return inline
      ? this.storage.downloadUrl(row.storageKey, row.fileName)
      : this.storage.saveUrl(row.storageKey, row.fileName);
  }

  private portalScope(actor: Principal, shipmentId: string) {
    return {
      tenantId: actor.tenantId,
      shipmentId,
      shared: true,
      uploadedAt: { [Op.ne]: null },
      archivedAt: null,
    };
  }

  private async assertOwnShipment(actor: Principal, id: string, tx: Transaction): Promise<void> {
    const own =
      actor.customerId &&
      (await this.shipments.findOne({
        where: { id, tenantId: actor.tenantId, customerId: actor.customerId, archivedAt: null },
        attributes: ['id'],
        transaction: tx,
      }));
    if (!own) throw new ApiError(HttpStatus.NOT_FOUND, 'SHIPMENT_NOT_FOUND');
  }

  /** A shipment the caller is not assigned to counts as missing. */
  private async ownerExists(
    actor: Principal,
    type: AttachmentTarget,
    id: string,
    tx: Transaction,
  ): Promise<boolean> {
    const scope = type === 'shipment' ? visibleShipments(actor) : {};
    const owner = await this.ownerModel(type).findOne({
      where: { [Op.and]: [{ id, tenantId: actor.tenantId }, scope] },
      attributes: ['id'],
      transaction: tx,
    });
    return owner !== null;
  }

  private async assertOwnerExists(
    actor: Principal,
    type: AttachmentTarget,
    id: string,
    tx: Transaction,
  ): Promise<void> {
    if (!(await this.ownerExists(actor, type, id, tx)))
      throw new ApiError(HttpStatus.NOT_FOUND, TARGETS[type].notFound);
  }

  /** A file the caller may not see is reported as missing. */
  private async mustFind(
    actor: Principal,
    id: string,
    tx: Transaction,
    lock = false,
  ): Promise<Attachment> {
    const row = await this.attachments.findOne({
      where: { id, tenantId: actor.tenantId },
      transaction: tx,
      lock,
    });
    const visible =
      row &&
      roleAllows(actor.role, TARGETS[row.targetType].ability) &&
      (!row.shipmentId || (await this.ownerExists(actor, 'shipment', row.shipmentId, tx)));
    if (!visible) throw new ApiError(HttpStatus.NOT_FOUND, 'ATTACHMENT_NOT_FOUND');
    return row;
  }

  private async mustFindImage(
    actor: Principal,
    id: string,
    tx: Transaction,
    lock = false,
  ): Promise<Attachment> {
    const row = await this.mustFind(actor, id, tx, lock);
    if (!row.uploadedAt || row.archivedAt || !row.contentType.startsWith('image/'))
      throw new ApiError(HttpStatus.NOT_FOUND, 'ATTACHMENT_NOT_FOUND');
    return row;
  }

  /** Holds the attachment's id, so an upload for one picture can never be put on another. */
  private rotationKey(row: Attachment, uploadId: string): string {
    const targetId = row.shipmentId ?? row.ticketId ?? row.travelerId ?? row.paymentId;
    return `${row.tenantId}/${row.targetType}/${targetId}/${row.id}/${uploadId}`;
  }

  /** For a file nothing points at any more: the caller's change stands even if this fails. */
  private async discard(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (err) {
      this.logger.error(`stored file ${key} was replaced but not deleted: ${String(err)}`);
    }
  }

  private assertAllowed(actor: Principal, type: AttachmentTarget): void {
    if (!roleAllows(actor.role, TARGETS[type].ability))
      throw new ApiError(HttpStatus.NOT_FOUND, TARGETS[type].notFound);
  }

  private ownerModel(type: AttachmentTarget): ModelStatic<Shipment> {
    const models = {
      shipment: this.shipments,
      ticket: this.tickets,
      traveler: this.travelers,
      payment: this.payments,
    };
    return models[type] as ModelStatic<Shipment>;
  }

  private async toViews(rows: Attachment[], tx: Transaction): Promise<AttachmentView[]> {
    if (rows.length === 0) return [];
    const users = await this.users.findAll({
      where: { id: rows.map((r) => r.createdBy) },
      attributes: ['id', 'fullName'],
      transaction: tx,
    });
    const nameOf = new Map(users.map((u) => [u.id, u.fullName]));
    return Promise.all(
      rows.map(async (r) => ({
        ...(await this.fileOf(r)),
        targetType: r.targetType,
        targetId: (r.shipmentId ?? r.ticketId ?? r.travelerId ?? r.paymentId)!,
        shared: r.shared,
        pieces: r.pieces,
        createdBy: nameOf.get(r.createdBy)!,
        sentBy: r.sentBy,
        sentAt: r.sentAt,
      })),
    );
  }

  private async fileOf(r: Attachment): Promise<PortalFileView> {
    const previewUrl = r.contentType.startsWith('image/')
      ? await this.storage.downloadUrl(r.storageKey, r.fileName, PREVIEW_SECONDS)
      : null;
    return {
      previewUrl,
      id: r.id,
      fileName: r.fileName,
      contentType: r.contentType,
      size: r.size,
      createdAt: r.createdAt,
    };
  }

  private record(actor: Principal, action: string, row: Attachment, meta: ClientMeta) {
    return this.audit.record({
      action,
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'attachment',
      targetId: row.id,
      metadata: { target: row.targetType, fileName: row.fileName },
      meta,
    });
  }

  private run<T>(actor: Principal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, work);
  }
}
