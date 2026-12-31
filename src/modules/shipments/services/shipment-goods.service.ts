import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import type { Transaction } from 'sequelize';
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
import { toBase } from '../../../common/money/to-base.js';
import { roleAllows } from '../../../common/permissions/utils/role-allows.js';
import {
  ExchangeRate,
  Product,
  Shipment,
  ShipmentGoods,
  Tenant,
  type ConfirmedRate,
  type PriceUnit,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { RealtimeBus } from '../../realtime/realtime-bus.service.js';
import type { GoodsCostInput, GoodsInput } from '../schemas/shipments.schemas.js';
import type { GoodsCostsView, ShipmentGoodsView } from '../types/shipments.types.js';

const NO_COST = {
  costAmount: null,
  costCurrency: null,
  costRate: null,
  costBaseAmount: null,
  costBaseCurrency: null,
};

/** The goods bought and resold on a shipment. What they cost is only ever in `costs`. */
@Injectable()
export class ShipmentGoodsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly bus: RealtimeBus,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    @InjectModel(ShipmentGoods) private readonly goods: typeof ShipmentGoods,
    @InjectModel(Product) private readonly products: typeof Product,
    @InjectModel(Tenant) private readonly tenants: typeof Tenant,
    @InjectModel(ExchangeRate) private readonly rates: typeof ExchangeRate,
  ) {}

  async ofShipments(
    ids: readonly string[],
    tx: Transaction,
  ): Promise<Map<string, ShipmentGoodsView[]>> {
    const rows = await this.goods.findAll({
      where: { shipmentId: [...ids] },
      include: [{ model: Product, attributes: ['name'] }],
      order: [['position', 'ASC']],
      transaction: tx,
    });
    const found = new Map<string, ShipmentGoodsView[]>();
    for (const r of rows) {
      const own = found.get(r.shipmentId) ?? [];
      own.push({
        id: r.id,
        productId: r.productId,
        productName: r.product.name,
        unit: r.unit,
        quantity: Number(r.quantity),
        weightKg: r.weightKg === null ? null : Number(r.weightKg),
        price: Number(r.priceAmount),
      });
      found.set(r.shipmentId, own);
    }
    return found;
  }

  /** What each line of a shipment cost. Owner and admin only, by the route. */
  costs(actor: Principal, shipmentId: string): Promise<GoodsCostsView> {
    return this.run(actor, async (tx) => {
      const shipment = await this.shipments.findOne({
        where: { id: shipmentId, tenantId: actor.tenantId },
        attributes: ['id'],
        transaction: tx,
      });
      if (!shipment) throw new ApiError(HttpStatus.NOT_FOUND, 'SHIPMENT_NOT_FOUND');
      const rows = await this.goods.findAll({
        where: { shipmentId },
        order: [['position', 'ASC']],
        transaction: tx,
      });
      return {
        baseCurrency: await this.baseOf(actor, tx),
        lines: rows.map((r) => ({
          id: r.id,
          cost:
            r.costAmount === null
              ? null
              : {
                  amount: Number(r.costAmount),
                  currency: r.costCurrency!,
                  rate: r.costRate,
                  baseAmount: Number(r.costBaseAmount),
                  baseCurrency: r.costBaseCurrency!,
                },
        })),
      };
    });
  }

  /** Open after the first payment too: the customer's price does not depend on it. */
  async setCost(
    actor: Principal,
    shipmentId: string,
    id: string,
    cost: GoodsCostInput | null,
    meta: ClientMeta,
  ): Promise<GoodsCostsView> {
    await this.run(actor, async (tx) => {
      const row = await this.goods.findOne({
        where: { id, shipmentId, tenantId: actor.tenantId },
        transaction: tx,
        lock: tx.LOCK.UPDATE,
      });
      if (!row) throw new ApiError(HttpStatus.NOT_FOUND, 'GOODS_NOT_FOUND');
      const columns = this.costColumns(cost, Number(row.quantity), await this.baseOf(actor, tx));
      await this.rememberRates(actor, [columns.costRate], tx);
      await row.update(columns, { transaction: tx });
    });
    await this.audit.record({
      action: 'shipment.goods_cost_changed',
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'shipment',
      targetId: shipmentId,
      metadata: { goodsId: id, cost },
      meta,
    });
    await this.bus.emit(actor.tenantId, 'shipment:changed', { shipmentId });
    return this.costs(actor, shipmentId);
  }

  /**
   * Makes the shipment's lines the given ones. A line sent with its id and no cost keeps the cost it
   * has, so someone who may not see costs cannot wipe them without knowing.
   */
  async replace(
    actor: Principal,
    shipment: Shipment,
    lines: readonly GoodsInput[],
    tx: Transaction,
  ): Promise<void> {
    const { tenantId } = actor;
    if (lines.some((l) => l.cost !== undefined) && !roleAllows(actor.role, 'viewMoney'))
      throw new ApiError(HttpStatus.FORBIDDEN, 'MONEY_NOT_ALLOWED');
    const where = { shipmentId: shipment.id };
    const current = await this.goods.findAll({ where, transaction: tx });
    const units = await this.unitsOf(tenantId, current, lines, tx);

    const base = await this.baseOf(actor, tx);
    const used: (ConfirmedRate | null)[] = [];
    const rows = lines.map(({ id, cost, price, ...line }, position) => {
      const old = id ? current.find((r) => r.id === id) : undefined;
      if (id && !old) throw new ApiError(HttpStatus.NOT_FOUND, 'GOODS_NOT_FOUND');
      // A product counted differently since then does not change what this line says.
      const unit = old?.productId === line.productId ? old.unit : units.get(line.productId)!;
      assertQuantity(unit, line.quantity);
      let columns: object;
      if (cost !== undefined) {
        const fresh = this.costColumns(cost, line.quantity, base);
        if (fresh.costRate?.rate !== old?.costRate?.rate) used.push(fresh.costRate);
        columns = fresh;
      } else columns = this.keptCost(old, line);
      return {
        ...line,
        ...columns,
        ...(old && { id: old.id }),
        unit,
        weightKg: goodsWeight(unit, line.quantity, line.weightKg),
        priceAmount: price,
        position,
        shipmentId: shipment.id,
        tenantId,
      };
    });
    await this.rememberRates(actor, used, tx);
    await this.goods.destroy({ where, transaction: tx });
    if (rows.length) await this.goods.bulkCreate(rows as never[], { transaction: tx });
  }

  /**
   * What each product is counted in. An archived one stays on lines that already have it but cannot
   * be newly picked.
   */
  private async unitsOf(
    tenantId: string,
    current: ShipmentGoods[],
    lines: readonly GoodsInput[],
    tx: Transaction,
  ): Promise<Map<string, PriceUnit>> {
    const had = new Set(current.map((r) => r.productId));
    const ids = [...new Set(lines.map((l) => l.productId))];
    if (!ids.length) return new Map();
    const found = await this.products.findAll({
      where: { id: ids, tenantId },
      attributes: ['id', 'unit', 'archivedAt'],
      transaction: tx,
    });
    const usable = found.filter((p) => !p.archivedAt || had.has(p.id));
    if (usable.length !== ids.length) throw new ApiError(HttpStatus.NOT_FOUND, 'PRODUCT_NOT_FOUND');
    return new Map(usable.map((p) => [p.id, p.unit]));
  }

  /** The cost of one piece or kg stays; the line's total follows its quantity. */
  private keptCost(
    old: ShipmentGoods | undefined,
    line: Pick<GoodsInput, 'productId' | 'quantity'>,
  ): object {
    if (!old || old.costAmount === null || old.productId !== line.productId) return NO_COST;
    return {
      costAmount: old.costAmount,
      costCurrency: old.costCurrency,
      costRate: old.costRate,
      costBaseAmount: toBase(
        goodsAmount(Number(old.costAmount), line.quantity),
        old.costCurrency!,
        old.costBaseCurrency!,
        old.costRate,
      ),
      costBaseCurrency: old.costBaseCurrency,
    };
  }

  private costColumns(cost: GoodsCostInput | null, quantity: number, base: string) {
    return cost ? goodsCostColumns(cost, quantity, base) : NO_COST;
  }

  /** Confirmed rates are offered again next time. */
  private async rememberRates(
    { tenantId, userId }: Principal,
    rates: readonly (ConfirmedRate | null)[],
    tx: Transaction,
  ): Promise<void> {
    const distinct = new Map(
      rates.filter((r) => !!r).map((r) => [`${r.from}:${r.to}:${r.rate}`, r]),
    );
    for (const r of distinct.values())
      await this.rates.create(
        { tenantId, fromCurrency: r.from, toCurrency: r.to, rate: r.rate, createdBy: userId },
        { transaction: tx, returning: false },
      );
  }

  private async baseOf(actor: Principal, tx: Transaction): Promise<string> {
    return (await this.tenants.findByPk(actor.tenantId, { transaction: tx }))!.baseCurrency;
  }

  private run<T>(actor: Principal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, work);
  }
}
