import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import type { Transaction } from 'sequelize';
import {
  Order,
  OrderLine,
  OrderReturn,
  Payment,
  Product,
  StockLoss,
  StockLot,
} from '../../database/models/index.js';
import { ApiError } from '../api-error.js';
import { goodsAmount } from '../money/goods-amount.js';
import { exact } from '../money/quantity.js';
import { paymentStatusOf } from '../pricing/quote.service.js';

export interface LedgerLine {
  row: OrderLine;
  returned: number;
  /** Ordered and not given back. */
  left: number;
  /** The price of what is left. */
  amount: number;
}

export interface OrderFigures {
  lines: LedgerLine[];
  /** Live ones, oldest first. */
  returns: OrderReturn[];
  total: number;
  /** Payments less refunds, in the order's currency. More than `total` is owed to the customer. */
  paid: number;
  /** Nothing paid and nothing ever returned, so its goods and prices may still change. */
  editable: boolean;
}

/** What an order comes to and what was paid of it. Runs in the caller's tenant tx. */
@Injectable()
export class OrderLedgerService {
  constructor(
    @InjectModel(Order) private readonly orders: typeof Order,
    @InjectModel(OrderLine) private readonly lines: typeof OrderLine,
    @InjectModel(OrderReturn) private readonly returns: typeof OrderReturn,
    @InjectModel(Payment) private readonly payments: typeof Payment,
  ) {}

  /** Every change to an order, its returns or its payments starts here: one at a time. */
  async lock(tenantId: string, id: string, tx: Transaction): Promise<Order> {
    const order = await this.orders.findOne({
      where: { id, tenantId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!order) throw new ApiError(HttpStatus.NOT_FOUND, 'ORDER_NOT_FOUND');
    return order;
  }

  async figures(orderId: string, tx: Transaction): Promise<OrderFigures> {
    return (await this.figuresOf([orderId], tx)).get(orderId)!;
  }

  async figuresOf(ids: string[], tx: Transaction): Promise<Map<string, OrderFigures>> {
    const lines = await this.lines.findAll({
      where: { orderId: ids },
      include: [{ model: StockLot, include: [{ model: Product, attributes: ['name'] }] }],
      order: [['position', 'ASC']],
      transaction: tx,
    });
    const returns = await this.returns.findAll({
      where: { orderLineId: lines.map((l) => l.id) },
      include: [StockLoss],
      order: [['createdAt', 'ASC']],
      transaction: tx,
    });
    const payments = await this.payments.findAll({
      where: { orderId: ids, voidedAt: null },
      attributes: ['orderId', 'kind', 'invoiceAmount'],
      transaction: tx,
    });

    return new Map(
      ids.map((id) => {
        const own = lines.filter((l) => l.orderId === id);
        const all = returns.filter((r) => own.some((l) => l.id === r.orderLineId));
        const live = all.filter((r) => !r.archivedAt);
        const settled = payments.filter((p) => p.orderId === id);
        const ledger = own.map((row): LedgerLine => {
          const returned = exact(
            live
              .filter((r) => r.orderLineId === row.id)
              .reduce((sum, r) => sum + Number(r.quantity), 0),
          );
          const left = exact(Number(row.quantity) - returned);
          return { row, returned, left, amount: goodsAmount(Number(row.priceAmount), left) };
        });
        return [
          id,
          {
            lines: ledger,
            returns: live,
            total: ledger.reduce((sum, l) => sum + l.amount, 0),
            paid: settled.reduce(
              (sum, p) => sum + (p.kind === 'refund' ? -1 : 1) * Number(p.invoiceAmount),
              0,
            ),
            editable: settled.length === 0 && all.length === 0,
          },
        ];
      }),
    );
  }

  /** Call after anything that changes what the order comes to or what was paid. */
  async settle(order: Order, tx: Transaction): Promise<OrderFigures> {
    const figures = await this.figures(order.id, tx);
    const { lines, paid, total } = figures;
    // Its payments would no longer cover what was given back.
    if (paid < 0) throw new ApiError(HttpStatus.CONFLICT, 'ORDER_HAS_REFUNDS');
    const status = lines.every((l) => l.left === 0) ? 'cancelled' : paymentStatusOf(paid, total);
    await order.update({ status }, { transaction: tx });
    return figures;
  }
}
