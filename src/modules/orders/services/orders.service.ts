import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, QueryTypes, literal, type Transaction, type WhereOptions } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { assertQuantity, goodsAmount } from '../../../common/money/goods-amount.js';
import { exact } from '../../../common/money/quantity.js';
import { OrderLedgerService } from '../../../common/orders/order-ledger.service.js';
import { paginate, searchWhere, type Paginated } from '../../../common/pagination/index.js';
import { StockLedgerService } from '../../../common/stock/stock-ledger.service.js';
import {
  Customer,
  Order,
  OrderLine,
  OrderReturn,
  StockLoss,
  User,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { CreateReturnDto, ListOrdersQuery, SaveOrderDto } from '../schemas/orders.schemas.js';
import type { OrderView } from '../types/orders.types.js';

/** Stock sold to customers. An order takes its goods out of the stock as soon as it is saved. */
@Injectable()
export class OrdersService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly sequelize: Sequelize,
    private readonly ledger: OrderLedgerService,
    private readonly stock: StockLedgerService,
    @InjectModel(Order) private readonly orders: typeof Order,
    @InjectModel(OrderLine) private readonly lines: typeof OrderLine,
    @InjectModel(OrderReturn) private readonly returns: typeof OrderReturn,
    @InjectModel(StockLoss) private readonly losses: typeof StockLoss,
    @InjectModel(Customer) private readonly customers: typeof Customer,
    @InjectModel(User) private readonly users: typeof User,
  ) {}

  list(actor: Principal, query: ListOrdersQuery): Promise<Paginated<OrderView>> {
    return this.run(actor, async (tx) => {
      const filters: WhereOptions[] = [{ tenantId: actor.tenantId }];
      if (query.status) filters.push({ status: query.status });
      if (query.customerId) filters.push({ customerId: query.customerId });
      const byName = searchWhere(['$customer.name$'], query.q);
      const number = /^#?(\d{1,9})$/.exec(query.q ?? '')?.[1];
      if (byName) filters.push(number ? { [Op.or]: [byName, { number: Number(number) }] } : byName);
      const page = await paginate(this.orders, query, {
        where: { [Op.and]: filters },
        include: [{ model: Customer, attributes: ['name'], required: true }],
        sortMap: { created: 'createdAt', customer: literal('"customer"."name"') as never },
        transaction: tx,
      });
      return { items: await this.toViews(page.items, tx), meta: page.meta };
    });
  }

  get(actor: Principal, id: string): Promise<OrderView> {
    return this.run(actor, (tx) => this.viewOf(actor, id, tx));
  }

  async create(actor: Principal, dto: SaveOrderDto, meta: ClientMeta): Promise<OrderView> {
    const { tenantId, userId } = actor;
    const view = await this.run(actor, async (tx) => {
      await this.assertCustomer(tenantId, dto.customerId, tx);
      const order = await this.orders.create(
        {
          tenantId,
          number: await this.nextNumber(tenantId, tx),
          customerId: dto.customerId,
          currency: dto.currency,
          note: dto.note,
          createdBy: userId,
        },
        { transaction: tx },
      );
      await this.take(order, dto.lines, tx);
      return this.viewOf(actor, order.id, tx);
    });
    await this.record(actor, 'order.created', view.id, { number: view.number }, meta);
    return view;
  }

  /** Until the first payment. What it no longer takes goes back to the stock. */
  async update(
    actor: Principal,
    id: string,
    dto: SaveOrderDto,
    meta: ClientMeta,
  ): Promise<OrderView> {
    const view = await this.run(actor, async (tx) => {
      const order = await this.ledger.lock(actor.tenantId, id, tx);
      if (!(await this.ledger.figures(id, tx)).editable)
        throw new ApiError(HttpStatus.CONFLICT, 'ORDER_LOCKED');
      if (dto.customerId !== order.customerId)
        await this.assertCustomer(actor.tenantId, dto.customerId, tx);
      const { customerId, currency, note } = dto;
      await order.update({ customerId, currency, note }, { transaction: tx });
      await this.lines.destroy({ where: { orderId: id }, transaction: tx });
      await this.take(order, dto.lines, tx);
      return this.viewOf(actor, id, tx);
    });
    await this.record(actor, 'order.updated', id, { lines: dto.lines }, meta);
    return view;
  }

  /** Goods that come back lower what the order comes to; money given back is a refund of its own. */
  async addReturn(
    actor: Principal,
    id: string,
    dto: CreateReturnDto,
    meta: ClientMeta,
  ): Promise<OrderView> {
    const { tenantId, userId } = actor;
    const view = await this.run(actor, async (tx) => {
      const order = await this.ledger.lock(tenantId, id, tx);
      const { lines } = await this.ledger.figures(id, tx);
      const given = dto.lines.map(({ lineId, quantity }) => {
        const line = lines.find((l) => l.row.id === lineId);
        if (!line) throw new ApiError(HttpStatus.NOT_FOUND, 'ORDER_NOT_FOUND');
        assertQuantity(line.row.lot.unit, quantity);
        if (quantity > line.left) throw new ApiError(HttpStatus.CONFLICT, 'RETURN_TOO_MUCH');
        return { orderLineId: lineId, stockLotId: line.row.stockLotId, quantity };
      });
      await this.stock.lock(
        tenantId,
        given.map((g) => g.stockLotId),
        tx,
      );
      const shared = { tenantId, note: dto.note, createdBy: userId };
      for (const { orderLineId, stockLotId, quantity } of given) {
        const loss =
          dto.outcome === 'stock'
            ? null
            : await this.losses.create(
                { ...shared, stockLotId, quantity, reason: dto.outcome },
                { transaction: tx },
              );
        await this.returns.create(
          { ...shared, orderLineId, quantity, stockLossId: loss?.id ?? null },
          { transaction: tx },
        );
      }
      await this.ledger.settle(order, tx);
      return this.viewOf(actor, id, tx);
    });
    await this.record(actor, 'order.returned', id, { lines: dto.lines, to: dto.outcome }, meta);
    return view;
  }

  /** For one entered by mistake: the goods are the customer's again, if nobody else has them now. */
  async removeReturn(
    actor: Principal,
    id: string,
    returnId: string,
    meta: ClientMeta,
  ): Promise<OrderView> {
    const view = await this.run(actor, async (tx) => {
      const order = await this.ledger.lock(actor.tenantId, id, tx);
      const { lines, returns } = await this.ledger.figures(id, tx);
      const found = returns.find((r) => r.id === returnId);
      if (!found) throw new ApiError(HttpStatus.NOT_FOUND, 'RETURN_NOT_FOUND');
      const lotId = lines.find((l) => l.row.id === found.orderLineId)!.row.stockLotId;
      await this.stock.lock(actor.tenantId, [lotId], tx);
      const archived = { archivedAt: new Date() };
      await found.update(archived, { transaction: tx });
      if (found.stockLossId)
        await this.losses.update(archived, {
          where: { id: found.stockLossId, archivedAt: null },
          transaction: tx,
        });
      if ((await this.stock.figures([lotId], tx)).get(lotId)!.left < 0)
        throw new ApiError(HttpStatus.CONFLICT, 'STOCK_NOT_ENOUGH');
      await this.ledger.settle(order, tx);
      return this.viewOf(actor, id, tx);
    });
    await this.record(actor, 'order.return_removed', id, { returnId }, meta);
    return view;
  }

  /** Takes the goods out of the stock, which must be here and be enough. */
  private async take(order: Order, lines: SaveOrderDto['lines'], tx: Transaction): Promise<void> {
    const ids = lines.map((l) => l.stockLotId);
    const lots = await this.stock.lock(order.tenantId, ids, tx);
    const figures = await this.stock.figures([...lots.keys()], tx);
    for (const [id, lot] of lots) {
      if (!lot.arrivedAt) throw new ApiError(HttpStatus.CONFLICT, 'STOCK_NOT_ARRIVED');
      const own = lines.filter((l) => l.stockLotId === id);
      for (const { quantity, price } of own) {
        assertQuantity(lot.unit, quantity);
        // A price so small that this much of it comes to nothing.
        if (goodsAmount(price, quantity) <= 0)
          throw new ApiError(HttpStatus.CONFLICT, 'INVALID_TOTAL');
      }
      if (exact(own.reduce((sum, l) => sum + l.quantity, 0)) > figures.get(id)!.left)
        throw new ApiError(HttpStatus.CONFLICT, 'STOCK_NOT_ENOUGH');
    }
    await this.lines.bulkCreate(
      lines.map(({ stockLotId, quantity, price }, position) => ({
        tenantId: order.tenantId,
        orderId: order.id,
        stockLotId,
        quantity,
        priceAmount: price,
        position,
      })) as never[],
      { transaction: tx, returning: false },
    );
  }

  private async assertCustomer(tenantId: string, id: string, tx: Transaction): Promise<void> {
    const found = await this.customers.count({
      where: { id, tenantId, archivedAt: null },
      transaction: tx,
    });
    if (!found) throw new ApiError(HttpStatus.NOT_FOUND, 'CUSTOMER_NOT_FOUND');
  }

  /** The lock serialises a company; orders are never deleted, so numbers never repeat. */
  private async nextNumber(tenantId: string, tx: Transaction): Promise<number> {
    await this.sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
      replacements: { key: `order-number:${tenantId}` },
      type: QueryTypes.SELECT,
      transaction: tx,
    });
    const last = await this.orders.max<number, Order>('number', {
      where: { tenantId },
      transaction: tx,
    });
    return (last ?? 0) + 1;
  }

  private async viewOf(actor: Principal, id: string, tx: Transaction): Promise<OrderView> {
    const row = await this.orders.findOne({
      where: { id, tenantId: actor.tenantId },
      include: [{ model: Customer, attributes: ['name'] }],
      transaction: tx,
    });
    if (!row) throw new ApiError(HttpStatus.NOT_FOUND, 'ORDER_NOT_FOUND');
    return (await this.toViews([row], tx))[0];
  }

  /** `customer` must be loaded. */
  private async toViews(rows: Order[], tx: Transaction): Promise<OrderView[]> {
    if (rows.length === 0) return [];
    const figures = await this.ledger.figuresOf(
      rows.map((r) => r.id),
      tx,
    );
    const all = [...figures.values()];
    const sources = await this.stock.sources(
      all.flatMap((f) => f.lines.map((l) => l.row.lot.ticketLegId)),
      tx,
    );
    const people = [...rows, ...all.flatMap((f) => f.returns)].map((r) => r.createdBy);
    const users = await this.users.findAll({
      where: { id: [...new Set(people)] },
      attributes: ['id', 'fullName'],
      transaction: tx,
    });
    const nameOf = new Map(users.map((u) => [u.id, u.fullName]));

    return rows.map((r) => {
      const { lines, returns, total, paid, editable } = figures.get(r.id)!;
      return {
        id: r.id,
        number: r.number,
        customer: { id: r.customerId, name: r.customer.name },
        currency: r.currency,
        status: r.status,
        note: r.note,
        lines: lines.map(({ row, returned, amount }) => ({
          id: row.id,
          stockLotId: row.stockLotId,
          product: { id: row.lot.productId, name: row.lot.product.name },
          unit: row.lot.unit,
          ticket: sources.get(row.lot.ticketLegId) ?? null,
          quantity: Number(row.quantity),
          returned,
          price: Number(row.priceAmount),
          amount,
        })),
        returns: returns.map((x) => {
          const { lot } = lines.find((l) => l.row.id === x.orderLineId)!.row;
          return {
            id: x.id,
            lineId: x.orderLineId,
            productName: lot.product.name,
            unit: lot.unit,
            quantity: Number(x.quantity),
            // A loss taken back on the stock page put the goods in the stock after all.
            outcome: x.loss && !x.loss.archivedAt ? x.loss.reason : 'stock',
            note: x.note,
            createdBy: nameOf.get(x.createdBy)!,
            createdAt: x.createdAt,
          };
        }),
        total,
        paid,
        balance: total - paid,
        editable,
        createdBy: nameOf.get(r.createdBy)!,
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
      targetType: 'order',
      targetId,
      metadata,
      meta,
    });
  }

  private run<T>(actor: Principal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, work);
  }
}
