import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import {
  Op,
  QueryTypes,
  literal,
  type Includeable,
  type Transaction,
  type WhereOptions,
} from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { notesAuthor } from '../../../common/notes/notes-author.js';
import { paginate, type Paginated } from '../../../common/pagination/index.js';
import {
  ArchivableCrudService,
  type ArchivableListQuery,
  type CrudConfig,
} from '../../../common/master-data/services/archivable-crud.service.js';
import { roleAllows } from '../../../common/permissions/utils/role-allows.js';
import { visibleShipments } from '../../../common/permissions/utils/visible-shipments.js';
import { QuoteService } from '../../../common/pricing/quote.service.js';
import { sumKg } from '../../../common/travel/capacity.js';
import { LegLimitService } from '../../../common/travel/leg-limit.service.js';
import { UserNamesService } from '../../../common/users/user-names.service.js';
import {
  Category,
  Customer,
  CustomerAddress,
  CustomerPhone,
  Flight,
  Shipment,
  ShipmentItem,
  ShipmentStatusHistory,
  TicketLeg,
  User,
  type ShipmentStatus,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { RealtimeBus } from '../../realtime/realtime-bus.service.js';
import type {
  CreateShipmentDto,
  ItemInput,
  ListShipmentsQuery,
  UpdateShipmentDto,
} from '../schemas/shipments.schemas.js';
import type { ShipmentView, StatusChangeView } from '../types/shipments.types.js';
import { shipmentFilters } from '../utils/shipment-filters.js';
import { ShipmentAssigneesService } from './shipment-assignees.service.js';
import { LegGuardService } from '../../../common/travel/leg-guard.service.js';
import { ShipmentGoodsService } from './shipment-goods.service.js';
import { ShipmentLegsService } from './shipment-legs.service.js';

/** Row-level security keeps it to the caller's company. */
const HAS_PICTURES = `(SELECT shipment_id FROM attachments WHERE shipment_id IS NOT NULL
  AND content_type LIKE 'image/%' AND uploaded_at IS NOT NULL AND archived_at IS NULL)`;

const MAX_NUMBER_QUERY = 2_147_483_647;

@Injectable()
export class ShipmentsService extends ArchivableCrudService<
  Shipment,
  ShipmentView,
  CreateShipmentDto,
  UpdateShipmentDto
> {
  protected readonly config: CrudConfig = {
    entity: 'shipment',
    notFound: 'SHIPMENT_NOT_FOUND',
    searchColumns: ['$customer.name$'],
    sortMap: { created: 'createdAt', number: 'number' },
    fallbackOrder: [['createdAt', 'DESC']],
  };

  constructor(
    db: TenantDb,
    audit: AuditService,
    private readonly sequelize: Sequelize,
    private readonly legs: ShipmentLegsService,
    private readonly assignees: ShipmentAssigneesService,
    private readonly goods: ShipmentGoodsService,
    private readonly legGuard: LegGuardService,
    private readonly legLimit: LegLimitService,
    private readonly quotes: QuoteService,
    private readonly bus: RealtimeBus,
    private readonly userNames: UserNamesService,
    @InjectModel(Shipment) model: typeof Shipment,
    @InjectModel(ShipmentItem) private readonly items: typeof ShipmentItem,
    @InjectModel(ShipmentStatusHistory) private readonly history: typeof ShipmentStatusHistory,
    @InjectModel(Customer) private readonly customers: typeof Customer,
    @InjectModel(CustomerAddress) private readonly addresses: typeof CustomerAddress,
    @InjectModel(CustomerPhone) private readonly phones: typeof CustomerPhone,
    @InjectModel(Category) private readonly categories: typeof Category,
  ) {
    super(db, audit, model);
  }

  get(actor: Principal, id: string): Promise<ShipmentView> {
    return this.db.run(this.scope(actor), async (tx) => {
      const row = await this.mustFind(actor, id, tx);
      const [view] = await this.toViews([row], tx);
      return { ...view, history: await this.historyOf(id, tx) };
    });
  }

  override async create(
    actor: Principal,
    dto: CreateShipmentDto,
    meta: ClientMeta,
  ): Promise<ShipmentView> {
    // Someone who only sees their own shipments must not lose the one they just made.
    const assigneeIds = roleAllows(actor.role, 'viewAllShipments')
      ? dto.assigneeIds
      : [...new Set([...(dto.assigneeIds ?? []), actor.userId])];
    return this.announce(actor, await super.create(actor, { ...dto, assigneeIds }, meta));
  }

  override async update(
    actor: Principal,
    id: string,
    dto: UpdateShipmentDto,
    meta: ClientMeta,
  ): Promise<ShipmentView> {
    const view = await super.update(actor, id, dto, meta);
    if (dto.assigneeIds)
      await this.bus.restrictChats(
        actor.tenantId,
        [{ targetType: 'shipment', targetId: id }],
        view.assignees.map((a) => a.id),
      );
    return this.announce(actor, view);
  }

  override async setArchived(
    actor: Principal,
    id: string,
    archived: boolean,
    meta: ClientMeta,
  ): Promise<ShipmentView> {
    return this.announce(actor, await super.setArchived(actor, id, archived, meta));
  }

  async changeStatus(
    actor: Principal,
    id: string,
    status: ShipmentStatus,
    meta: ClientMeta,
  ): Promise<ShipmentView> {
    const { view, from } = await this.db.run(this.scope(actor), async (tx) => {
      const row = await this.mustFind(actor, id, tx, true);
      const previous = row.status;
      if (previous !== status) {
        await row.update({ status }, { transaction: tx });
        await this.addHistory(actor, row, previous, tx);
      }
      return { view: (await this.toViews([row], tx))[0], from: previous };
    });
    if (from !== status)
      await this.audit.record({
        action: 'shipment.status_changed',
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        targetType: 'shipment',
        targetId: id,
        metadata: { from, to: status },
        meta,
      });
    return from === status ? view : this.announce(actor, view);
  }

  /** What a new shipment of this customer would be priced in. */
  priceCurrency(actor: Principal, customerId: string | undefined) {
    return this.db.run(this.scope(actor), (tx) =>
      this.quotes.currencyFor({ tenantId: actor.tenantId, customerId }, tx),
    );
  }

  /** The same shipments as `list`, only those with pictures, with their customer and flight. */
  async withPictures(
    actor: Principal,
    query: ListShipmentsQuery,
    tx: Transaction,
  ): Promise<Paginated<Shipment>> {
    const where = await this.listWhere(actor, query, tx);
    return paginate(this.model, query, {
      where: { [Op.and]: [...where, { id: { [Op.in]: literal(HAS_PICTURES) } }] },
      attributes: ['id', 'createdAt'],
      include: [
        { model: Customer, attributes: ['name'], required: true },
        {
          model: TicketLeg,
          attributes: ['id'],
          required: true,
          include: [{ model: Flight, attributes: ['flightNumber', 'departsAt'], required: true }],
        },
      ],
      sortMap: this.config.sortMap,
      fallbackOrder: this.config.fallbackOrder,
      transaction: tx,
    });
  }

  /** Tells open screens to reload this shipment; the event carries nothing but its id. */
  private async announce(actor: Principal, view: ShipmentView): Promise<ShipmentView> {
    await this.bus.emit(actor.tenantId, 'shipment:changed', { shipmentId: view.id });
    return view;
  }

  protected visibleTo(actor: Principal): WhereOptions {
    return visibleShipments(actor);
  }

  protected listInclude(): Includeable[] {
    return [{ model: Customer, attributes: [], required: true }];
  }

  protected searchFilter(q: string | undefined): WhereOptions | undefined {
    const byName = super.searchFilter(q);
    const number = Number(q?.replace(/^#/, ''));
    if (!byName || !Number.isInteger(number) || number < 1 || number > MAX_NUMBER_QUERY)
      return byName;
    return { [Op.or]: [byName, { number }] };
  }

  protected listFilters(query: ArchivableListQuery): Promise<WhereOptions[]> {
    return Promise.resolve(shipmentFilters(query as ListShipmentsQuery, this.sequelize));
  }

  protected async attributes(
    actor: Principal,
    row: Shipment | null,
    dto: CreateShipmentDto | UpdateShipmentDto,
    tx: Transaction,
  ): Promise<Record<string, unknown>> {
    const { tenantId } = actor;
    const customerId = dto.customerId ?? row!.customerId;
    const newCustomer = customerId !== row?.customerId;
    if (newCustomer) {
      const customer = await this.customers.findOne({
        where: { id: customerId, tenantId, archivedAt: null },
        transaction: tx,
      });
      if (!customer) throw new ApiError(HttpStatus.NOT_FOUND, 'CUSTOMER_NOT_FOUND');
    }
    if (dto.ticketLegId && dto.ticketLegId !== row?.ticketLegId)
      await this.legGuard.assertOpen(tenantId, dto.ticketLegId, tx);
    const legId = dto.ticketLegId ?? row!.ticketLegId;
    // Unchanged placements are left alone; an archived one is checked when it comes back.
    if (!row?.archivedAt && (newCustomer || legId !== row?.ticketLegId))
      await this.legLimit.assertCustomerFree(legId, customerId, row?.id ?? null, tx);

    if (row && (dto.items || dto.goods || newCustomer))
      await this.assertUnlocked(actor, row.id, tx);

    const extra: Record<string, unknown> = {
      ...notesAuthor(actor.userId, row?.notes, dto.notes),
      ...(await this.addressCopy(customerId, dto.addressId, newCustomer, tx)),
      ...(await this.phoneCopy(customerId, dto.phoneId, newCustomer, tx)),
    };
    if (dto.goods) {
      const currency = dto.goods.lines.length ? dto.goods.currency : null;
      const byHand = row?.manualPricing?.currency;
      if (currency && byHand && currency !== byHand)
        throw new ApiError(HttpStatus.CONFLICT, 'GOODS_CURRENCY_MISMATCH');
      extra.goodsCurrency = currency;
    }
    if (!row) {
      extra.number = await this.nextNumber(tenantId, tx);
      extra.createdBy = actor.userId;
    }
    return extra;
  }

  protected async saveRelations(
    row: Shipment,
    dto: CreateShipmentDto | UpdateShipmentDto,
    tx: Transaction,
    actor: Principal,
  ): Promise<void> {
    if (dto.items) await this.replaceItems(row, dto.items, tx);
    if (dto.goods) await this.goods.replace(actor, row, dto.goods.lines, tx);
    if (dto.assigneeIds) await this.assignees.replace(actor, row, dto.assigneeIds, tx);
  }

  protected afterCreate(actor: Principal, row: Shipment, tx: Transaction): Promise<void> {
    return this.addHistory(actor, row, null, tx);
  }

  protected async beforeArchive(
    actor: Principal,
    row: Shipment,
    archived: boolean,
    tx: Transaction,
  ): Promise<void> {
    // Money received must be voided before the goods can disappear from the books.
    if (archived && (await this.quotes.liveInvoice(row.id, tx)))
      throw new ApiError(HttpStatus.CONFLICT, 'SHIPMENT_HAS_PAYMENTS');
    // A shipment cannot come back onto a cancelled ticket or flight.
    if (!archived) await this.legGuard.assertOpen(actor.tenantId, row.ticketLegId, tx);
  }

  protected async afterArchive(
    _actor: Principal,
    row: Shipment,
    archived: boolean,
    tx: Transaction,
  ): Promise<void> {
    if (!archived)
      await this.legLimit.assertCustomerFree(row.ticketLegId, row.customerId, row.id, tx);
  }

  /** Locks the row first, so a payment cannot freeze the price halfway through an edit. */
  private async assertUnlocked(actor: Principal, id: string, tx: Transaction): Promise<void> {
    await this.mustFind(actor, id, tx, true);
    if (await this.quotes.liveInvoice(id, tx))
      throw new ApiError(HttpStatus.CONFLICT, 'SHIPMENT_PRICE_LOCKED');
  }

  protected async toViews(rows: Shipment[], tx: Transaction): Promise<ShipmentView[]> {
    if (rows.length === 0) return [];
    const [customers, items, legs, prices, assignees, goods, writers] = await Promise.all([
      this.customers.findAll({
        where: { id: rows.map((r) => r.customerId) },
        attributes: ['id', 'name'],
        transaction: tx,
      }),
      this.items.findAll({
        where: { shipmentId: rows.map((r) => r.id) },
        include: [Category],
        order: [['position', 'ASC']],
        transaction: tx,
      }),
      this.legs.views(
        rows.map((r) => r.ticketLegId),
        tx,
      ),
      this.quotes.totals(rows, tx),
      this.assignees.ofShipments(
        rows.map((r) => r.id),
        tx,
      ),
      this.goods.ofShipments(
        rows.map((r) => r.id),
        tx,
      ),
      this.userNames.of(
        rows.map((r) => r.notesBy),
        tx,
      ),
    ]);
    const nameOf = new Map(customers.map((c) => [c.id, c.name]));

    return rows.map((r) => {
      const own = items.filter((i) => i.shipmentId === r.id);
      const ownGoods = goods.get(r.id) ?? [];
      const { locked, currency, total } = prices.get(r.id)!;
      return {
        id: r.id,
        number: r.number,
        status: r.status,
        paymentStatus: r.paymentStatus,
        priceLocked: locked,
        customer: { id: r.customerId, name: nameOf.get(r.customerId)! },
        leg: legs.get(r.ticketLegId)!,
        assignees: assignees.get(r.id) ?? [],
        delivery: {
          countryCode: r.deliveryCountryCode,
          city: r.deliveryCity,
          line: r.deliveryLine,
          notes: r.deliveryNotes,
          phone: r.deliveryPhone,
        },
        notes: r.notes,
        notesBy: writers.get(r.notesBy ?? '') ?? null,
        items: own.map((i) => ({
          id: i.id,
          categoryId: i.categoryId,
          categoryName: i.category.name,
          description: i.description,
          quantity: i.quantity,
          weightKg: Number(i.weightKg),
        })),
        goods: ownGoods,
        goodsCurrency: r.goodsCurrency ?? null,
        price: { currency, total },
        weightKg: sumKg([...own, ...ownGoods].map((i) => i.weightKg ?? 0)),
        createdAt: r.createdAt,
        archivedAt: r.archivedAt,
      };
    });
  }

  private async historyOf(shipmentId: string, tx: Transaction): Promise<StatusChangeView[]> {
    const rows = await this.history.findAll({
      where: { shipmentId },
      include: [{ model: User, attributes: ['fullName'] }],
      order: [
        ['changedAt', 'ASC'],
        ['id', 'ASC'],
      ],
      transaction: tx,
    });
    return rows.map((h) => ({
      from: h.fromStatus,
      to: h.toStatus,
      changedAt: h.changedAt,
      changedBy: h.user.fullName,
    }));
  }

  private async addHistory(
    actor: Principal,
    row: Shipment,
    from: ShipmentStatus | null,
    tx: Transaction,
  ): Promise<void> {
    await this.history.create(
      {
        tenantId: actor.tenantId,
        shipmentId: row.id,
        fromStatus: from,
        toStatus: row.status,
        changedBy: actor.userId,
      },
      { transaction: tx, returning: false },
    );
  }

  /** Numbers never repeat: rows are only archived, and the lock serialises a company's creations. */
  private async nextNumber(tenantId: string, tx: Transaction): Promise<number> {
    await this.sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
      replacements: { key: `shipment-number:${tenantId}` },
      type: QueryTypes.SELECT,
      transaction: tx,
    });
    const last = await this.model.max<number, Shipment>('number', {
      where: { tenantId },
      transaction: tx,
    });
    return (last ?? 0) + 1;
  }

  private async addressCopy(
    customerId: string,
    addressId: string | null | undefined,
    newCustomer: boolean,
    tx: Transaction,
  ): Promise<Record<string, string | null>> {
    // Left out: keep the copy, unless it belonged to the previous customer.
    if (addressId === undefined && !newCustomer) return {};
    const address = addressId
      ? await this.addresses.findOne({ where: { id: addressId, customerId }, transaction: tx })
      : null;
    if (addressId && !address) throw new ApiError(HttpStatus.NOT_FOUND, 'ADDRESS_NOT_FOUND');
    return {
      deliveryCountryCode: address?.countryCode ?? null,
      deliveryCity: address?.city ?? null,
      deliveryLine: address?.line ?? null,
      deliveryNotes: address?.notes ?? null,
    };
  }

  private async phoneCopy(
    customerId: string,
    phoneId: string | null | undefined,
    newCustomer: boolean,
    tx: Transaction,
  ): Promise<Record<string, string | null>> {
    if (phoneId === undefined && !newCustomer) return {};
    const phone = phoneId
      ? await this.phones.findOne({ where: { id: phoneId, customerId }, transaction: tx })
      : null;
    if (phoneId && !phone) throw new ApiError(HttpStatus.NOT_FOUND, 'PHONE_NOT_FOUND');
    return { deliveryPhone: phone?.number ?? null };
  }

  private async replaceItems(
    row: Shipment,
    items: readonly ItemInput[],
    tx: Transaction,
  ): Promise<void> {
    const { id: shipmentId, tenantId } = row;
    const current = await this.items.findAll({ where: { shipmentId }, transaction: tx });
    // An archived category stays on lines that already have it but cannot be newly picked.
    const had = new Set(current.map((i) => i.categoryId));
    const added = [...new Set(items.map((i) => i.categoryId).filter((id) => !had.has(id)))];
    if (added.length) {
      const found = await this.categories.count({
        where: { id: added, tenantId, archivedAt: null },
        transaction: tx,
      });
      if (found !== added.length) throw new ApiError(HttpStatus.NOT_FOUND, 'CATEGORY_NOT_FOUND');
    }
    await this.items.destroy({ where: { shipmentId }, transaction: tx });
    if (items.length)
      await this.items.bulkCreate(
        items.map((i, position) => ({ ...i, position, shipmentId, tenantId })) as never[],
        { transaction: tx },
      );
  }
}
