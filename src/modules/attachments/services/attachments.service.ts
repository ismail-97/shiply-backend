import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type ModelStatic, type Transaction } from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError, type ErrorCode } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { paginate, type Paginated } from '../../../common/pagination/index.js';
import type { Ability } from '../../../common/permissions/types/ability.types.js';
import { visibleShipments } from '../../../common/permissions/utils/visible-shipments.js';
import { formatLocalTime } from '../../../common/travel/local-time.js';
import { roleAllows } from '../../../common/permissions/utils/role-allows.js';
import {
  Attachment,
  Flight,
  Payment,
  Shipment,
  Ticket,
  TicketLeg,
  Traveler,
  User,
  type AttachmentTarget,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { ListShipmentsQuery } from '../../shipments/schemas/shipments.schemas.js';
import { ShipmentsService } from '../../shipments/services/shipments.service.js';
import { StorageService } from '../../storage/storage.service.js';
import {
  MAX_FILES,
  type CreateAttachmentDto,
  type FinishReplacementDto,
  type MoveAttachmentsDto,
  type StartReplacementDto,
  type UpdateAttachmentDto,
  type ListAttachmentsQuery,
  type PortalFilesQuery,
} from '../schemas/attachments.schemas.js';
import type {
  AttachmentView,
  PortalFileView,
  ShipmentPicturesView,
} from '../types/attachments.types.js';
import { nameForType } from '../utils/name-for-type.js';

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
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly shipmentLists: ShipmentsService,
    @InjectModel(Attachment) private readonly attachments: typeof Attachment,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    @InjectModel(Ticket) private readonly tickets: typeof Ticket,
    @InjectModel(TicketLeg) private readonly legs: typeof TicketLeg,
    @InjectModel(Traveler) private readonly travelers: typeof Traveler,
    @InjectModel(Payment) private readonly payments: typeof Payment,
    @InjectModel(User) private readonly users: typeof User,
  ) {}

  list(actor: Principal, query: ListAttachmentsQuery): Promise<Paginated<AttachmentView>> {
    const { targetType, targetId, ticketLegId } = query;
    this.assertAllowed(actor, targetType);
    return this.run(actor, async (tx) => {
      await this.assertOwnerExists(actor, targetType, targetId, tx);
      const page = await paginate(this.attachments, query, {
        where: {
          tenantId: actor.tenantId,
          [`${targetType}Id`]: targetId,
          ...(ticketLegId && { ticketLegId }),
          uploadedAt: { [Op.ne]: null },
          archivedAt: null,
        },
        sortMap: { created: 'createdAt' },
        transaction: tx,
      });
      return { items: await this.toViews(page.items, tx), meta: page.meta };
    });
  }

  /** The pictures of every shipment the filters match, for sharing them; a page counts shipments. */
  shipmentPictures(
    actor: Principal,
    query: ListShipmentsQuery,
  ): Promise<Paginated<ShipmentPicturesView>> {
    return this.run(actor, async (tx) => {
      const page = await this.shipmentLists.withPictures(actor, query, tx);
      // A record holds at most MAX_FILES files, so a page of shipments bounds these.
      const rows = await this.attachments.findAll({
        where: {
          tenantId: actor.tenantId,
          shipmentId: page.items.map((s) => s.id),
          contentType: { [Op.startsWith]: 'image/' },
          uploadedAt: { [Op.ne]: null },
          archivedAt: null,
        },
        order: [
          ['createdAt', 'ASC'],
          ['id', 'ASC'],
        ],
        transaction: tx,
      });
      const pictures = new Map<string, AttachmentView[]>();
      for (const view of await this.toViews(rows, tx))
        pictures.set(view.targetId, [...(pictures.get(view.targetId) ?? []), view]);
      const items = page.items.map((s) => ({
        shipmentId: s.id,
        customerName: s.customer.name,
        flightNumber: s.leg.flight.flightNumber,
        departsAt: formatLocalTime(s.leg.flight.departsAt),
        pictures: pictures.get(s.id) ?? [],
      }));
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
      const ticketLegId =
        targetType === 'ticket' ? await this.legOf(actor, targetId, dto.ticketLegId, tx) : null;
      const owner = ticketLegId ? { ticketLegId } : { [`${targetType}Id`]: targetId };
      if ((await this.held(actor, owner, tx)) >= MAX_FILES)
        throw new ApiError(HttpStatus.CONFLICT, 'TOO_MANY_FILES');
      return this.attachments.create(
        {
          tenantId,
          targetType,
          [`${targetType}Id`]: targetId,
          ticketLegId,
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

  /** Files a ticket's files under another of its flights. All of them, or none. */
  async move(actor: Principal, dto: MoveAttachmentsDto, meta: ClientMeta): Promise<void> {
    const ids = [...new Set(dto.ids)];
    const { ticketLegId } = dto;
    this.assertAllowed(actor, 'ticket');
    const moved = await this.run(actor, async (tx) => {
      const { tenantId } = actor;
      // The lock lets moves to one flight count its files one after the other.
      const leg = await this.legs.findOne({
        where: { id: ticketLegId, tenantId },
        transaction: tx,
        lock: true,
      });
      if (!leg) throw new ApiError(HttpStatus.NOT_FOUND, 'LEG_NOT_FOUND');
      const rows = await this.attachments.findAll({
        where: {
          id: ids,
          tenantId,
          ticketId: leg.ticketId,
          uploadedAt: { [Op.ne]: null },
          archivedAt: null,
        },
        transaction: tx,
      });
      if (rows.length !== ids.length)
        throw new ApiError(HttpStatus.NOT_FOUND, 'ATTACHMENT_NOT_FOUND');
      const coming = rows.filter((r) => r.ticketLegId !== ticketLegId);
      if ((await this.held(actor, { ticketLegId }, tx)) + coming.length > MAX_FILES)
        throw new ApiError(HttpStatus.CONFLICT, 'TOO_MANY_FILES');
      await this.attachments.update(
        { ticketLegId },
        { where: { id: coming.map((r) => r.id), tenantId }, transaction: tx },
      );
      return coming;
    });
    for (const row of moved) await this.record(actor, 'attachment.moved', row, meta);
  }

  /** Hands out an upload URL for an edited copy; the picture changes once `finishReplacement` sees it. */
  async startReplacement(
    actor: Principal,
    id: string,
    dto: StartReplacementDto,
  ): Promise<{ uploadId: string; uploadUrl: string }> {
    const row = await this.run(actor, (tx) => this.mustFindImage(actor, id, tx));
    const uploadId = randomUUID();
    const key = this.replacementKey(row, uploadId);
    return { uploadId, uploadUrl: await this.storage.uploadUrl(key, dto.contentType, dto.size) };
  }

  /** Puts the edited copy in place of the picture, then deletes the old one from storage. */
  async finishReplacement(
    actor: Principal,
    id: string,
    { uploadId, contentType }: FinishReplacementDto,
    meta: ClientMeta,
  ): Promise<AttachmentView> {
    const seen = await this.run(actor, (tx) => this.mustFindImage(actor, id, tx));
    const storageKey = this.replacementKey(seen, uploadId);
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
    await this.storage.discard(old);
    await this.record(actor, 'attachment.edited', row, meta);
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
    // Someone edited the picture in the meantime.
    if (row.storageKey !== seen.storageKey) await this.storage.discard(row.storageKey);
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

  /** How many files count towards the limit. */
  private held(actor: Principal, owner: Record<string, string>, tx: Transaction): Promise<number> {
    return this.attachments.count({
      where: {
        tenantId: actor.tenantId,
        ...owner,
        uploadedAt: { [Op.ne]: null },
        archivedAt: null,
      },
      transaction: tx,
    });
  }

  /** The named flight of the ticket, or its first one. */
  private async legOf(
    actor: Principal,
    ticketId: string,
    legId: string | undefined,
    tx: Transaction,
  ): Promise<string> {
    const leg = await this.legs.findOne({
      where: { ticketId, tenantId: actor.tenantId, ...(legId && { id: legId }) },
      include: [{ model: Flight, attributes: ['departsAt'], required: true }],
      order: [
        [{ model: Flight, as: 'flight' }, 'departsAt', 'ASC'],
        ['id', 'ASC'],
      ],
      transaction: tx,
    });
    if (!leg) throw new ApiError(HttpStatus.NOT_FOUND, 'LEG_NOT_FOUND');
    return leg.id;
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
  private replacementKey(row: Attachment, uploadId: string): string {
    const targetId = row.shipmentId ?? row.ticketId ?? row.travelerId ?? row.paymentId;
    return `${row.tenantId}/${row.targetType}/${targetId}/${row.id}/${uploadId}`;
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
        ticketLegId: r.ticketLegId,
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
