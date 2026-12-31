import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import type { Transaction } from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { assertQuantity, goodsAmount, goodsWeight } from '../../../common/money/goods-amount.js';
import { exact } from '../../../common/money/quantity.js';
import { toBase } from '../../../common/money/to-base.js';
import { QuoteService } from '../../../common/pricing/quote.service.js';
import { LegGuardService } from '../../../common/travel/leg-guard.service.js';
import {
  Cost,
  Shipment,
  ShipmentGoods,
  ShipmentItem,
  StockLot,
  type ShipmentStatus,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { RealtimeBus } from '../../realtime/realtime-bus.service.js';
import type { GoodsToStockView } from '../types/stock.types.js';

const HERE: readonly ShipmentStatus[] = ['arrived', 'ready_to_deliver', 'delivered'];

/** Turns goods that were entered in a shipment, though nobody had bought them, into stock. */
@Injectable()
export class GoodsToStockService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly bus: RealtimeBus,
    private readonly quotes: QuoteService,
    private readonly legGuard: LegGuardService,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    @InjectModel(ShipmentGoods) private readonly goods: typeof ShipmentGoods,
    @InjectModel(ShipmentItem) private readonly items: typeof ShipmentItem,
    @InjectModel(Cost) private readonly costs: typeof Cost,
    @InjectModel(StockLot) private readonly lots: typeof StockLot,
  ) {}

  /** All or part of one line. A shipment left with nothing in it is archived. */
  async move(
    actor: Principal,
    shipmentId: string,
    goodsId: string,
    quantity: number,
    meta: ClientMeta,
  ): Promise<GoodsToStockView> {
    const scope = { tenantId: actor.tenantId, userId: actor.userId };
    const view = await this.db.run(scope, async (tx) => {
      const { shipment, line } = await this.lock(actor.tenantId, shipmentId, goodsId, tx);
      assertQuantity(line.unit, quantity);
      const rest = exact(Number(line.quantity) - quantity);
      if (rest < 0) throw new ApiError(HttpStatus.CONFLICT, 'GOODS_NOT_ENOUGH');
      if (line.costAmount === null) throw new ApiError(HttpStatus.CONFLICT, 'GOODS_COST_MISSING');
      await this.legGuard.assertOpen(actor.tenantId, shipment.ticketLegId, tx);

      const moved = this.share(line, quantity, null);
      const lot = await this.lots.create(
        {
          ...moved,
          tenantId: actor.tenantId,
          productId: line.productId,
          ticketLegId: shipment.ticketLegId,
          unit: line.unit,
          priceAmount: line.priceAmount,
          priceCurrency: shipment.goodsCurrency,
          costAmount: line.costAmount,
          costCurrency: line.costCurrency,
          costRate: line.costRate,
          costBaseCurrency: line.costBaseCurrency,
          arrivedAt: HERE.includes(shipment.status) ? new Date() : null,
          createdBy: actor.userId,
          // As old as the goods are, because orders take the oldest stock first.
          createdAt: shipment.createdAt,
        },
        { transaction: tx },
      );
      if (rest > 0) await line.update(this.share(line, rest, moved.weightKg), { transaction: tx });
      else await line.destroy({ transaction: tx });
      return { stockId: lot.id, shipmentArchived: await this.tidy(shipment, tx) };
    });

    const record = (action: string, targetType: string, targetId: string, metadata: object) =>
      this.audit.record({
        action,
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        targetType,
        targetId,
        metadata: { ...metadata },
        meta,
      });
    await record('stock.added', 'stock', view.stockId, { quantity, shipmentId });
    await record('shipment.goods_to_stock', 'shipment', shipmentId, {
      goodsId,
      quantity,
      stockId: view.stockId,
    });
    if (view.shipmentArchived) await record('shipment.archived', 'shipment', shipmentId, {});
    await this.bus.emit(actor.tenantId, 'shipment:changed', { shipmentId });
    return view;
  }

  /** The row lock keeps a payment from freezing the price meanwhile. */
  private async lock(tenantId: string, shipmentId: string, goodsId: string, tx: Transaction) {
    const locked = { transaction: tx, lock: tx.LOCK.UPDATE };
    const shipment = await this.shipments.findOne({
      where: { id: shipmentId, tenantId, archivedAt: null },
      ...locked,
    });
    if (!shipment) throw new ApiError(HttpStatus.NOT_FOUND, 'SHIPMENT_NOT_FOUND');
    if (await this.quotes.liveInvoice(shipmentId, tx))
      throw new ApiError(HttpStatus.CONFLICT, 'SHIPMENT_PRICE_LOCKED');
    const line = await this.goods.findOne({
      where: { id: goodsId, shipmentId, tenantId },
      ...locked,
    });
    if (!line) throw new ApiError(HttpStatus.NOT_FOUND, 'GOODS_NOT_FOUND');
    return { shipment, line };
  }

  /** The figures of a part of a line. `taken` is the weight that already went to the other part. */
  private share(line: ShipmentGoods, quantity: number, taken: number | null) {
    const whole = line.weightKg === null ? null : Number(line.weightKg);
    const part =
      whole === null
        ? null
        : taken === null
          ? (whole * quantity) / Number(line.quantity)
          : whole - taken;
    return {
      quantity,
      weightKg: goodsWeight(
        line.unit,
        quantity,
        part === null ? null : Math.round(part * 100) / 100 || null,
      ),
      costBaseAmount: toBase(
        goodsAmount(Number(line.costAmount), quantity),
        line.costCurrency!,
        line.costBaseCurrency!,
        line.costRate,
      ),
    };
  }

  /** Costs still to be charged keep an otherwise empty shipment open. */
  private async tidy(shipment: Shipment, tx: Transaction): Promise<boolean> {
    const own = { where: { shipmentId: shipment.id }, transaction: tx };
    if (await this.goods.count(own)) return false;
    await shipment.update({ goodsCurrency: null }, { transaction: tx });
    if (await this.items.count(own)) return false;
    const costs = await this.costs.count({
      where: { shipmentId: shipment.id, archivedAt: null },
      transaction: tx,
    });
    if (costs) return false;
    await shipment.update({ archivedAt: new Date() }, { transaction: tx });
    return true;
  }
}
