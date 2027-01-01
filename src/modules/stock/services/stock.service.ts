import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { literal, Op, type Transaction, type WhereOptions } from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import {
  assertQuantity,
  goodsAmount,
  goodsCostColumns,
  goodsWeight,
} from '../../../common/money/goods-amount.js';
import { exact } from '../../../common/money/quantity.js';
import { toBase } from '../../../common/money/to-base.js';
import { paginate, searchWhere, type Paginated } from '../../../common/pagination/index.js';
import {
  LEFT,
  StockLedgerService,
  type LotFigures,
  type StockWeight,
  type StockedProduct,
} from '../../../common/stock/stock-ledger.service.js';
import { LegGuardService } from '../../../common/travel/leg-guard.service.js';
import {
  ExchangeRate,
  Product,
  StockLoss,
  StockLot,
  Tenant,
  TicketLeg,
  User,
  type LossReason,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type {
  ArriveStockDto,
  CreateLossDto,
  CreateStockDto,
  ListStockQuery,
  SetStockTicketDto,
  StockState,
  UpdateStockDto,
} from '../schemas/stock.schemas.js';
import type { StockView } from '../types/stock.types.js';

const STATE_FILTERS: Record<StockState, WhereOptions[]> = {
  on_way: [{ arrivedAt: null }],
  available: [{ arrivedAt: { [Op.ne]: null } }, literal(`${LEFT} > 0`)],
  finished: [{ arrivedAt: { [Op.ne]: null } }, literal(`${LEFT} <= 0`)],
};

/** Goods bought before anyone ordered them, what came of them and what was lost. Orders sell them. */
@Injectable()
export class StockService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly legGuard: LegGuardService,
    private readonly ledger: StockLedgerService,
    @InjectModel(StockLot) private readonly lots: typeof StockLot,
    @InjectModel(StockLoss) private readonly losses: typeof StockLoss,
    @InjectModel(Product) private readonly products: typeof Product,
    @InjectModel(TicketLeg) private readonly legs: typeof TicketLeg,
    @InjectModel(Tenant) private readonly tenants: typeof Tenant,
    @InjectModel(ExchangeRate) private readonly rates: typeof ExchangeRate,
    @InjectModel(User) private readonly users: typeof User,
  ) {}

  list(actor: Principal, query: ListStockQuery): Promise<Paginated<StockView>> {
    return this.run(actor, async (tx) => {
      const filters: WhereOptions[] = [{ tenantId: actor.tenantId, archivedAt: null }];
      if (query.state) filters.push(...STATE_FILTERS[query.state]);
      if (query.productId) filters.push({ productId: query.productId });
      if (query.ticketId) {
        const legs = await this.legs.findAll({
          where: { ticketId: query.ticketId, tenantId: actor.tenantId },
          attributes: ['id'],
          transaction: tx,
        });
        filters.push({ ticketLegId: legs.map((l) => l.id) });
      }
      const search = searchWhere(['$product.name$'], query.q);
      if (search) filters.push(search);
      const page = await paginate(this.lots, query, {
        where: { [Op.and]: filters },
        include: [{ model: Product, attributes: ['name'], required: true }],
        sortMap: { created: 'createdAt', product: literal('"product"."name"') as never },
        transaction: tx,
      });
      return { items: await this.toViews(page.items, tx), meta: page.meta };
    });
  }

  /** What is here right now, whatever the list is filtered by. */
  weight(actor: Principal): Promise<StockWeight> {
    return this.run(actor, async (tx) => {
      const { weightKg, unweighedPieces } = await this.ledger.totals(actor.tenantId, tx);
      return { weightKg, unweighedPieces };
    });
  }

  /** The same goods as `weight`, by product. */
  byProduct(actor: Principal): Promise<StockedProduct[]> {
    return this.run(actor, (tx) => this.ledger.products(actor.tenantId, tx));
  }

  async create(actor: Principal, dto: CreateStockDto, meta: ClientMeta): Promise<StockView> {
    const { tenantId, userId } = actor;
    const view = await this.run(actor, async (tx) => {
      const product = await this.products.findOne({
        where: { id: dto.productId, tenantId, archivedAt: null },
        transaction: tx,
      });
      if (!product) throw new ApiError(HttpStatus.NOT_FOUND, 'PRODUCT_NOT_FOUND');
      if (dto.ticketLegId) await this.legGuard.assertOpen(tenantId, dto.ticketLegId, tx);
      const { unit } = product;
      assertQuantity(unit, dto.quantity);
      const row = await this.lots.create(
        {
          tenantId,
          productId: product.id,
          ticketLegId: dto.ticketLegId,
          unit,
          quantity: dto.quantity,
          weightKg: goodsWeight(unit, dto.quantity, dto.weightKg),
          priceAmount: dto.price?.amount ?? null,
          priceCurrency: dto.price?.currency ?? null,
          ...(await this.newCost(actor, dto.cost, dto.quantity, tx)),
          arrivedAt: dto.ticketLegId ? null : new Date(),
          createdBy: userId,
        },
        { transaction: tx },
      );
      return this.viewOf(actor, row.id, tx);
    });
    await this.record(actor, 'stock.added', view.id, { quantity: view.quantity }, meta);
    return view;
  }

  /** Corrects what was entered. The product stays what it is. */
  async update(
    actor: Principal,
    id: string,
    dto: UpdateStockDto,
    meta: ClientMeta,
  ): Promise<StockView> {
    const view = await this.run(actor, async (tx) => {
      const row = await this.lock(actor, id, tx);
      const quantity = dto.quantity ?? Number(row.quantity);
      assertQuantity(row.unit, quantity);
      const { lost, sold } = await this.goneOf(id, tx);
      if (quantity < exact(lost + sold))
        throw new ApiError(HttpStatus.CONFLICT, 'STOCK_NOT_ENOUGH');
      const entered = dto.weightKg !== undefined ? dto.weightKg : row.weightKg;
      await row.update(
        {
          quantity,
          weightKg: goodsWeight(row.unit, quantity, entered == null ? null : Number(entered)),
          ...(dto.price !== undefined && {
            priceAmount: dto.price?.amount ?? null,
            priceCurrency: dto.price?.currency ?? null,
          }),
          ...(dto.cost
            ? await this.newCost(actor, dto.cost, quantity, tx)
            : { costBaseAmount: this.keptBaseCost(row, quantity) }),
        },
        { transaction: tx },
      );
      return this.viewOf(actor, id, tx);
    });
    await this.record(actor, 'stock.updated', id, { fields: Object.keys(dto) }, meta);
    return view;
  }

  /**
   * Says which ticket the goods came on. Reports find the ticket through the lot, so what was sold
   * and lost before counts for that ticket too.
   */
  async setTicket(
    actor: Principal,
    id: string,
    { ticketLegId }: SetStockTicketDto,
    meta: ClientMeta,
  ): Promise<StockView> {
    const { view, from } = await this.run(actor, async (tx) => {
      const row = await this.lock(actor, id, tx);
      const previous = row.ticketLegId;
      if (ticketLegId !== previous) {
        if (ticketLegId) await this.legGuard.assertOpen(actor.tenantId, ticketLegId, tx);
        else if (!row.arrivedAt) throw new ApiError(HttpStatus.CONFLICT, 'STOCK_NOT_ARRIVED');
        await row.update({ ticketLegId }, { transaction: tx });
      }
      return { view: await this.viewOf(actor, id, tx), from: previous };
    });
    if (ticketLegId !== from)
      await this.record(actor, 'stock.ticket_changed', id, { from, to: ticketLegId }, meta);
    return view;
  }

  /** What did not come is a loss of the same ticket. */
  async arrive(
    actor: Principal,
    id: string,
    { quantity }: ArriveStockDto,
    meta: ClientMeta,
  ): Promise<StockView> {
    const view = await this.run(actor, async (tx) => {
      const row = await this.lock(actor, id, tx);
      if (row.arrivedAt) throw new ApiError(HttpStatus.CONFLICT, 'STOCK_ALREADY_ARRIVED');
      assertQuantity(row.unit, quantity);
      const missing = exact(Number(row.quantity) - quantity);
      if (missing < 0) throw new ApiError(HttpStatus.CONFLICT, 'STOCK_NOT_ENOUGH');
      await row.update({ arrivedAt: new Date() }, { transaction: tx });
      if (missing > 0) await this.lose(actor, id, missing, 'missing', null, tx);
      return this.viewOf(actor, id, tx);
    });
    await this.record(actor, 'stock.arrived', id, { quantity }, meta);
    return view;
  }

  /** Takes out stock that was entered by mistake. */
  async archive(actor: Principal, id: string, meta: ClientMeta): Promise<void> {
    await this.run(actor, async (tx) => {
      const row = await this.lock(actor, id, tx);
      const { lost, sold } = await this.goneOf(id, tx);
      if (sold > 0) throw new ApiError(HttpStatus.CONFLICT, 'STOCK_HAS_ORDERS');
      if (lost > 0) throw new ApiError(HttpStatus.CONFLICT, 'STOCK_HAS_LOSSES');
      await row.update({ archivedAt: new Date() }, { transaction: tx });
    });
    await this.record(actor, 'stock.archived', id, {}, meta);
  }

  async addLoss(
    actor: Principal,
    id: string,
    dto: CreateLossDto,
    meta: ClientMeta,
  ): Promise<StockView> {
    const view = await this.run(actor, async (tx) => {
      const row = await this.lock(actor, id, tx);
      if (!row.arrivedAt) throw new ApiError(HttpStatus.CONFLICT, 'STOCK_NOT_ARRIVED');
      assertQuantity(row.unit, dto.quantity);
      if (dto.quantity > (await this.goneOf(id, tx)).left)
        throw new ApiError(HttpStatus.CONFLICT, 'STOCK_NOT_ENOUGH');
      await this.lose(actor, id, dto.quantity, dto.reason, dto.note, tx);
      return this.viewOf(actor, id, tx);
    });
    const { quantity, reason } = dto;
    await this.record(actor, 'stock.lost', id, { quantity, reason }, meta);
    return view;
  }

  async removeLoss(
    actor: Principal,
    id: string,
    lossId: string,
    meta: ClientMeta,
  ): Promise<StockView> {
    const view = await this.run(actor, async (tx) => {
      await this.lock(actor, id, tx);
      const [removed] = await this.losses.update(
        { archivedAt: new Date() },
        {
          where: { id: lossId, stockLotId: id, tenantId: actor.tenantId, archivedAt: null },
          transaction: tx,
        },
      );
      if (!removed) throw new ApiError(HttpStatus.NOT_FOUND, 'STOCK_NOT_FOUND');
      return this.viewOf(actor, id, tx);
    });
    await this.record(actor, 'stock.loss_removed', id, { lossId }, meta);
    return view;
  }

  private lose(
    { tenantId, userId }: Principal,
    stockLotId: string,
    quantity: number,
    reason: LossReason,
    note: string | null,
    tx: Transaction,
  ): Promise<StockLoss> {
    return this.losses.create(
      { tenantId, stockLotId, quantity, reason, note, createdBy: userId },
      { transaction: tx },
    );
  }

  private async lock({ tenantId }: Principal, id: string, tx: Transaction): Promise<StockLot> {
    return (await this.ledger.lock(tenantId, [id], tx)).get(id)!;
  }

  private async goneOf(id: string, tx: Transaction): Promise<LotFigures> {
    return (await this.ledger.figures([id], tx)).get(id)!;
  }

  private async newCost(
    { tenantId, userId }: Principal,
    cost: CreateStockDto['cost'],
    quantity: number,
    tx: Transaction,
  ) {
    const base = (await this.tenants.findByPk(tenantId, { transaction: tx }))!.baseCurrency;
    const columns = goodsCostColumns(cost, quantity, base);
    const { costRate: rate } = columns;
    // Confirmed rates are offered again next time.
    if (rate)
      await this.rates.create(
        {
          tenantId,
          fromCurrency: rate.from,
          toCurrency: rate.to,
          rate: rate.rate,
          createdBy: userId,
        },
        { transaction: tx, returning: false },
      );
    return columns;
  }

  private keptBaseCost(row: StockLot, quantity: number): number {
    const amount = goodsAmount(Number(row.costAmount), quantity);
    return toBase(amount, row.costCurrency, row.costBaseCurrency, row.costRate);
  }

  private async viewOf(actor: Principal, id: string, tx: Transaction): Promise<StockView> {
    const row = await this.lots.findOne({
      where: { id, tenantId: actor.tenantId },
      include: [{ model: Product, attributes: ['name'] }],
      transaction: tx,
    });
    return (await this.toViews([row!], tx))[0];
  }

  /** `product` must be loaded. */
  private async toViews(rows: StockLot[], tx: Transaction): Promise<StockView[]> {
    if (rows.length === 0) return [];
    const losses = await this.losses.findAll({
      where: { stockLotId: rows.map((r) => r.id), archivedAt: null },
      order: [['createdAt', 'ASC']],
      transaction: tx,
    });
    const users = await this.users.findAll({
      where: { id: [...new Set(losses.map((l) => l.createdBy))] },
      attributes: ['id', 'fullName'],
      transaction: tx,
    });
    const figures = await this.ledger.figures(
      rows.map((r) => r.id),
      tx,
    );
    const sources = await this.ledger.sources(
      rows.map((r) => r.ticketLegId),
      tx,
    );
    const nameOf = new Map(users.map((u) => [u.id, u.fullName]));

    return rows.map((r) => {
      const own = losses.filter((l) => l.stockLotId === r.id);
      const { sold, left: remaining } = figures.get(r.id)!;
      return {
        id: r.id,
        product: { id: r.productId, name: r.product.name },
        unit: r.unit,
        ticket: sources.get(r.ticketLegId) ?? null,
        state: !r.arrivedAt ? 'on_way' : remaining > 0 ? 'available' : 'finished',
        quantity: Number(r.quantity),
        sold,
        remaining,
        weightKg: r.weightKg === null ? null : Number(r.weightKg),
        price:
          r.priceAmount === null || r.priceCurrency === null
            ? null
            : { amount: Number(r.priceAmount), currency: r.priceCurrency },
        cost: {
          amount: Number(r.costAmount),
          currency: r.costCurrency,
          rate: r.costRate,
          baseAmount: Number(r.costBaseAmount),
          baseCurrency: r.costBaseCurrency,
        },
        losses: own.map((l) => ({
          id: l.id,
          quantity: Number(l.quantity),
          reason: l.reason,
          note: l.note,
          createdBy: nameOf.get(l.createdBy)!,
          createdAt: l.createdAt,
        })),
        arrivedAt: r.arrivedAt,
        createdAt: r.createdAt,
      };
    });
  }

  private record(
    actor: Principal,
    action: string,
    targetId: string,
    metadata: Record<string, unknown>,
    meta: ClientMeta,
  ) {
    return this.audit.record({
      action,
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'stock',
      targetId,
      metadata,
      meta,
    });
  }

  private run<T>(actor: Principal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, work);
  }
}
