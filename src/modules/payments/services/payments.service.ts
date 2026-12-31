import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { QueryTypes, type Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { OrderLedgerService } from '../../../common/orders/order-ledger.service.js';
import { paginate, type Paginated } from '../../../common/pagination/index.js';
import { QuoteService, paymentStatusOf, priceOf } from '../../../common/pricing/quote.service.js';
import type { QuoteView } from '../../../common/pricing/quote.types.js';
import {
  Invoice,
  InvoiceLine,
  Payment,
  Shipment,
  type PaymentKind,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { RealtimeBus } from '../../realtime/realtime-bus.service.js';
import type { CreatePaymentDto, ListPaymentsQuery } from '../schemas/payments.schemas.js';
import type { PaymentView } from '../types/payments.types.js';
import { PaymentStore } from './payment-store.service.js';

@Injectable()
export class PaymentsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly quotes: QuoteService,
    private readonly orders: OrderLedgerService,
    private readonly store: PaymentStore,
    private readonly sequelize: Sequelize,
    private readonly bus: RealtimeBus,
    @InjectModel(Payment) private readonly payments: typeof Payment,
    @InjectModel(Invoice) private readonly invoices: typeof Invoice,
    @InjectModel(InvoiceLine) private readonly invoiceLines: typeof InvoiceLine,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
  ) {}

  list(actor: Principal, query: ListPaymentsQuery): Promise<Paginated<PaymentView>> {
    return this.run(actor, async (tx) => {
      const page = await paginate(this.payments, query, {
        where: {
          tenantId: actor.tenantId,
          ...(query.shipmentId && { shipmentId: query.shipmentId }),
          ...(query.orderId && { orderId: query.orderId }),
        },
        sortMap: { paid: 'paidOn', created: 'createdAt' },
        fallbackOrder: [['createdAt', 'DESC']],
        transaction: tx,
      });
      return { items: await this.store.views(page.items, tx), meta: page.meta };
    });
  }

  /** The first payment on a shipment freezes its price into an invoice. */
  async create(
    actor: Principal,
    shipmentId: string,
    dto: CreatePaymentDto,
    meta: ClientMeta,
  ): Promise<PaymentView> {
    const view = await this.run(actor, async (tx) => {
      const shipment = await this.lockShipment(actor, shipmentId, tx);
      if (shipment.archivedAt) throw new ApiError(HttpStatus.NOT_FOUND, 'SHIPMENT_NOT_FOUND');
      const invoice =
        (await this.quotes.liveInvoice(shipmentId, tx)) ?? (await this.freeze(actor, shipment, tx));

      const due = await this.quotes.dueOn(invoice, tx);
      if (due === null) throw new ApiError(HttpStatus.CONFLICT, 'PRICE_MISSING');
      const balance = due - (await this.quotes.paidOn(invoice.id, tx));
      const settled = this.store.settles(dto, invoice.currency, balance, 'OVERPAYMENT');
      const target = { shipmentId, invoiceId: invoice.id };
      const payment = await this.store.save(actor, target, dto, settled, tx);
      await this.settle(shipment, invoice, tx);
      return this.store.view(payment, tx);
    });
    await this.record(actor, 'payment.recorded', view.id, meta, {
      shipmentId,
      amount: dto.amount,
      currency: dto.currency,
      rates: dto.rates,
    });
    await this.bus.emit(actor.tenantId, 'shipment:changed', { shipmentId });
    return view;
  }

  /** A refund gives back only what the customer paid beyond what the order still comes to. */
  async createForOrder(
    actor: Principal,
    orderId: string,
    kind: PaymentKind,
    dto: CreatePaymentDto,
    meta: ClientMeta,
  ): Promise<PaymentView> {
    const view = await this.run(actor, async (tx) => {
      const order = await this.orders.lock(actor.tenantId, orderId, tx);
      const { total, paid } = await this.orders.figures(orderId, tx);
      const settled =
        kind === 'payment'
          ? this.store.settles(dto, order.currency, total - paid, 'OVERPAYMENT')
          : this.store.settles(dto, order.currency, paid - total, 'REFUND_TOO_MUCH');
      const payment = await this.store.save(actor, { orderId, kind }, dto, settled, tx);
      await this.orders.settle(order, tx);
      return this.store.view(payment, tx);
    });
    await this.record(actor, `${kind}.recorded`, view.id, meta, {
      orderId,
      amount: dto.amount,
      currency: dto.currency,
      rates: dto.rates,
    });
    return view;
  }

  async void(actor: Principal, id: string, reason: string, meta: ClientMeta): Promise<PaymentView> {
    const view = await this.run(actor, async (tx) => {
      const found = await this.payments.findOne({
        where: { id, tenantId: actor.tenantId },
        transaction: tx,
      });
      if (!found) throw new ApiError(HttpStatus.NOT_FOUND, 'PAYMENT_NOT_FOUND');
      const settle = found.orderId
        ? await this.lockOrderOf(actor, found.orderId, tx)
        : await this.lockShipmentOf(actor, found, tx);
      // Re-read under the lock: two people may void at once.
      await found.reload({ transaction: tx });
      if (found.voidedAt) throw new ApiError(HttpStatus.CONFLICT, 'PAYMENT_ALREADY_VOIDED');
      await found.update(
        { voidedAt: new Date(), voidedBy: actor.userId, voidReason: reason },
        { transaction: tx },
      );
      await settle();
      return this.store.view(found, tx);
    });
    await this.record(actor, 'payment.voided', id, meta, { reason });
    if (view.shipment)
      await this.bus.emit(actor.tenantId, 'shipment:changed', { shipmentId: view.shipment.id });
    return view;
  }

  /** Both return what brings the payment status up to date afterwards. */
  private async lockOrderOf(actor: Principal, orderId: string, tx: Transaction) {
    const order = await this.orders.lock(actor.tenantId, orderId, tx);
    return () => this.orders.settle(order, tx);
  }

  private async lockShipmentOf(actor: Principal, payment: Payment, tx: Transaction) {
    const shipment = await this.lockShipment(actor, payment.shipmentId!, tx);
    const invoice = (await this.invoices.findByPk(payment.invoiceId!, { transaction: tx }))!;
    return () => this.settle(shipment, invoice, tx);
  }

  /**
   * Derives the payment status from the live payments. With none left the invoice is voided too, so
   * a mistaken first payment does not lock the price for good.
   */
  private async settle(shipment: Shipment, invoice: Invoice, tx: Transaction): Promise<void> {
    const paid = await this.quotes.paidOn(invoice.id, tx);
    const paymentStatus = paymentStatusOf(paid, await this.quotes.dueOn(invoice, tx));
    if (paid <= 0) await invoice.update({ voidedAt: new Date() }, { transaction: tx });
    await shipment.update({ paymentStatus }, { transaction: tx });
  }

  private async freeze(actor: Principal, shipment: Shipment, tx: Transaction): Promise<Invoice> {
    const quote = await this.quotes.quote(shipment, tx);
    if (quote.total === null) throw new ApiError(HttpStatus.CONFLICT, 'PRICE_MISSING');
    // The costs on top are not part of the invoice: they can still change after it.
    const total = priceOf(quote)!;
    if (total <= 0) throw new ApiError(HttpStatus.CONFLICT, 'INVALID_TOTAL');
    const { tenantId } = actor;
    const invoice = await this.invoices.create(
      {
        tenantId,
        number: await this.nextNumber(tenantId, tx),
        shipmentId: shipment.id,
        currency: quote.currency,
        total,
        createdBy: actor.userId,
      },
      { transaction: tx },
    );
    await this.invoiceLines.bulkCreate(
      this.linesOf(quote).map((line, position) => ({
        ...line,
        position,
        tenantId,
        invoiceId: invoice.id,
      })) as never[],
      { transaction: tx, returning: false },
    );
    return invoice;
  }

  private linesOf(quote: QuoteView) {
    return [
      ...quote.lines.map((l) => ({
        kind: l.kind,
        label: l.categoryName,
        description: l.description,
        unit: l.unit,
        quantity: l.quantity,
        weightKg: l.weightKg,
        unitAmount: l.unitAmount,
        amount: l.amount,
      })),
      ...quote.adjustments.map((a) => ({ kind: 'adjustment', label: a.label, amount: a.amount })),
    ];
  }

  private async lockShipment(actor: Principal, id: string, tx: Transaction): Promise<Shipment> {
    const shipment = await this.shipments.findOne({
      where: { id, tenantId: actor.tenantId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!shipment) throw new ApiError(HttpStatus.NOT_FOUND, 'SHIPMENT_NOT_FOUND');
    return shipment;
  }

  /** Invoice numbers never repeat: rows are only voided, and the lock serialises a company. */
  private async nextNumber(tenantId: string, tx: Transaction): Promise<number> {
    await this.sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
      replacements: { key: `invoice-number:${tenantId}` },
      type: QueryTypes.SELECT,
      transaction: tx,
    });
    const last = await this.invoices.max<number, Invoice>('number', {
      where: { tenantId },
      transaction: tx,
    });
    return (last ?? 0) + 1;
  }

  private record(
    actor: Principal,
    action: string,
    id: string,
    meta: ClientMeta,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.record({
      action,
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'payment',
      targetId: id,
      metadata,
      meta,
    });
  }

  private run<T>(actor: Principal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, work);
  }
}
