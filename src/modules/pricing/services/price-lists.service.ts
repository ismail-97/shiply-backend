import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction } from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import {
  ArchivableCrudService,
  type CrudConfig,
} from '../../../common/master-data/services/archivable-crud.service.js';
import { paginate, type Paginated } from '../../../common/pagination/index.js';
import { today } from '../../../common/pricing/quote.service.js';
import {
  Category,
  Customer,
  PriceList,
  PriceListItem,
  PriceListVersion,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type {
  CreatePriceListDto,
  CreateVersionDto,
  UpdatePriceListDto,
  VersionsQuery,
} from '../schemas/pricing.schemas.js';
import type { PriceListView, PriceVersionView } from '../types/pricing.types.js';

@Injectable()
export class PriceListsService extends ArchivableCrudService<
  PriceList,
  PriceListView,
  CreatePriceListDto,
  UpdatePriceListDto
> {
  protected readonly config: CrudConfig = {
    entity: 'price_list',
    notFound: 'PRICE_LIST_NOT_FOUND',
    searchColumns: ['name'],
    sortMap: { name: 'name', created: 'createdAt' },
  };

  constructor(
    db: TenantDb,
    audit: AuditService,
    @InjectModel(PriceList) model: typeof PriceList,
    @InjectModel(PriceListVersion) private readonly versions: typeof PriceListVersion,
    @InjectModel(PriceListItem) private readonly prices: typeof PriceListItem,
    @InjectModel(Category) private readonly categories: typeof Category,
    @InjectModel(Customer) private readonly customers: typeof Customer,
  ) {
    super(db, audit, model);
  }

  listVersions(
    actor: Principal,
    id: string,
    query: VersionsQuery,
  ): Promise<Paginated<PriceVersionView>> {
    return this.db.run(this.scope(actor), async (tx) => {
      await this.mustFind(actor, id, tx);
      const page = await paginate(this.versions, query, {
        where: { priceListId: id },
        sortMap: { effective: 'effectiveFrom' },
        fallbackOrder: [
          ['effectiveFrom', 'DESC'],
          ['createdAt', 'DESC'],
        ],
        transaction: tx,
      });
      return { items: await this.versionViews(page.items, tx), meta: page.meta };
    });
  }

  async addVersion(
    actor: Principal,
    id: string,
    dto: CreateVersionDto,
    meta: ClientMeta,
  ): Promise<PriceListView> {
    const view = await this.db.run(this.scope(actor), async (tx) => {
      const list = await this.mustFind(actor, id, tx, true);
      const { tenantId } = actor;
      const wanted = [...new Set(dto.items.map((i) => i.categoryId).filter((c) => c !== null))];
      if (wanted.length) {
        const found = await this.categories.count({
          where: { id: wanted, tenantId },
          transaction: tx,
        });
        if (found !== wanted.length) throw new ApiError(HttpStatus.NOT_FOUND, 'CATEGORY_NOT_FOUND');
      }
      const version = await this.versions.create(
        { tenantId, priceListId: id, effectiveFrom: dto.effectiveFrom, createdBy: actor.userId },
        { transaction: tx },
      );
      await this.prices.bulkCreate(
        dto.items.map((i) => ({ ...i, tenantId, versionId: version.id })) as never[],
        { transaction: tx, returning: false },
      );
      return (await this.toViews([list], tx))[0];
    });
    await this.audit.record({
      action: 'price_list.version_added',
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'price_list',
      targetId: id,
      metadata: { effectiveFrom: dto.effectiveFrom, items: dto.items.length },
      meta,
    });
    return view;
  }

  getForCustomer(actor: Principal, customerId: string): Promise<{ priceListId: string | null }> {
    return this.db.run(this.scope(actor), async (tx) => {
      const customer = await this.mustFindCustomer(actor, customerId, tx);
      return { priceListId: customer.priceListId };
    });
  }

  async assignToCustomer(
    actor: Principal,
    customerId: string,
    priceListId: string | null,
    meta: ClientMeta,
  ): Promise<{ priceListId: string | null }> {
    await this.db.run(this.scope(actor), async (tx) => {
      const customer = await this.mustFindCustomer(actor, customerId, tx);
      if (priceListId) {
        const list = await this.mustFind(actor, priceListId, tx);
        if (list.archivedAt) throw new ApiError(HttpStatus.NOT_FOUND, 'PRICE_LIST_NOT_FOUND');
      }
      await customer.update({ priceListId }, { transaction: tx });
    });
    await this.audit.record({
      action: 'customer.price_list_changed',
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'customer',
      targetId: customerId,
      metadata: { priceListId },
      meta,
    });
    return { priceListId };
  }

  /** One default per company: taking the role means the previous holder gives it up first. */
  protected async beforeSave(
    actor: Principal,
    row: PriceList | null,
    dto: CreatePriceListDto | UpdatePriceListDto,
    tx: Transaction,
  ): Promise<void> {
    if (!dto.isDefault) return;
    await this.model.update(
      { isDefault: false },
      {
        where: { tenantId: actor.tenantId, ...(row && { id: { [Op.ne]: row.id } }) },
        transaction: tx,
      },
    );
  }

  protected async beforeArchive(
    _actor: Principal,
    row: PriceList,
    _archived: boolean,
    tx: Transaction,
  ): Promise<void> {
    // Neither direction keeps the default role: coming back must not collide with the new holder.
    await row.update({ isDefault: false }, { transaction: tx });
  }

  protected async toViews(rows: PriceList[], tx: Transaction): Promise<PriceListView[]> {
    if (rows.length === 0) return [];
    const inForce = await this.versions.findAll({
      where: {
        priceListId: rows.map((r) => r.id),
        effectiveFrom: { [Op.lte]: today() },
      },
      order: [
        ['effectiveFrom', 'DESC'],
        ['createdAt', 'DESC'],
      ],
      transaction: tx,
    });
    const latest = rows.flatMap((r) => inForce.find((v) => v.priceListId === r.id) ?? []);
    const views = await this.versionViews(latest, tx);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      currency: r.currency,
      isDefault: r.isDefault,
      current: views[latest.findIndex((v) => v.priceListId === r.id)] ?? null,
      archivedAt: r.archivedAt,
    }));
  }

  private async versionViews(
    rows: PriceListVersion[],
    tx: Transaction,
  ): Promise<PriceVersionView[]> {
    if (rows.length === 0) return [];
    const items = await this.prices.findAll({
      where: { versionId: rows.map((r) => r.id) },
      transaction: tx,
    });
    const categoryIds = items.map((i) => i.categoryId).filter((c) => c !== null);
    const categories = await this.categories.findAll({
      where: { id: [...new Set(categoryIds)] },
      attributes: ['id', 'name'],
      transaction: tx,
    });
    const nameOf = new Map(categories.map((c) => [c.id, c.name]));

    return rows.map((r) => ({
      id: r.id,
      effectiveFrom: r.effectiveFrom,
      createdAt: r.createdAt,
      items: items
        .filter((i) => i.versionId === r.id)
        .map((i) => ({
          categoryId: i.categoryId,
          categoryName: i.categoryId ? nameOf.get(i.categoryId)! : null,
          originCountry: i.originCountry,
          destinationCountry: i.destinationCountry,
          unit: i.unit,
          amount: Number(i.amount),
        }))
        .sort((a, b) => (a.categoryName ?? '￿').localeCompare(b.categoryName ?? '￿')),
    }));
  }

  private async mustFindCustomer(actor: Principal, id: string, tx: Transaction): Promise<Customer> {
    const customer = await this.customers.findOne({
      where: { id, tenantId: actor.tenantId },
      transaction: tx,
    });
    if (!customer) throw new ApiError(HttpStatus.NOT_FOUND, 'CUSTOMER_NOT_FOUND');
    return customer;
  }
}
