import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { QueryTypes, type Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { convert } from '../../../common/money/money.js';
import { paginate, type Paginated } from '../../../common/pagination/index.js';
import { QuoteService, paymentStatusOf, priceOf } from '../../../common/pricing/quote.service.js';
import type { QuoteView } from '../../../common/pricing/quote.types.js';
import {
  Customer,
  ExchangeRate,
  Invoice,
  InvoiceLine,
  Payment,
  Shipment,
  Tenant,
  User,
  type ConfirmedRate,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { RealtimeBus } from '../../realtime/realtime-bus.service.js';
import type { CreatePaymentDto, ListPaymentsQuery } from '../schemas/payments.schemas.js';
import type { PaymentView } from '../types/payments.types.js';

/** How far a converted payment may exceed the balance and still count as paying it off. */
const ROUNDING_SLACK = 0.005;

@Injectable()
export class PaymentsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly quotes: QuoteService,
    private readonly sequelize: Sequelize,
    private readonly bus: RealtimeBus,
    @InjectModel(Payment) private readonly payments: typeof Payment,
    @InjectModel(Invoice) private readonly invoices: typeof Invoice,
    @InjectModel(InvoiceLine) private readonly invoiceLines: typeof InvoiceLine,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    @InjectModel(Customer) private readonly customers: typeof Customer,
    @InjectModel(ExchangeRate) private readonly rates: typeof ExchangeRate,
    @InjectModel(Tenant) private readonly tenants: typeof Tenant,
    @InjectModel(User) private readonly users: typeof User,
  ) {}

  list(actor: Principal, query: ListPaymentsQuery): Promise<Paginated<PaymentView>> {
    return this.run(actor, async (tx) => {
      const page = await paginate(this.payments, query, {
        where: {
          tenantId: actor.tenantId,
          ...(query.shipmentId && { shipmentId: query.shipmentId }),
        },
        sortMap: { paid: 'paidOn', created: 'createdAt' },
        fallbackOrder: [['createdAt', 'DESC']],
        transaction: tx,
      });
      return { items: await this.toViews(page.items, tx), meta: page.meta };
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

      const tenant = (await this.tenants.findByPk(actor.tenantId, { transaction: tx }))!;
      let invoiceAmount = this.converted(dto, invoice.currency);
      const baseAmount = this.converted(dto, tenant.baseCurrency);
      const due = await this.quotes.dueOn(invoice, tx);
      if (due === null) throw new ApiError(HttpStatus.CONFLICT, 'PRICE_MISSING');
      const balance = due - (await this.quotes.paidOn(invoice.id, tx));
      const slack = dto.currency === invoice.currency ? 0 : Math.floor(balance * ROUNDING_SLACK);
      if (balance <= 0 || invoiceAmount > balance + slack || invoiceAmount <= 0)
        throw new ApiError(HttpStatus.CONFLICT, 'OVERPAYMENT');
      invoiceAmount = Math.min(invoiceAmount, balance);

      const payment = await this.payments.create(
        {
          tenantId: actor.tenantId,
          shipmentId,
          invoiceId: invoice.id,
          amount: dto.amount,
          currency: dto.currency,
          invoiceAmount,
          baseAmount,
          baseCurrency: tenant.baseCurrency,
          rates: dto.rates,
          paidOn: dto.paidOn,
          note: dto.note,
          createdBy: actor.userId,
        },
        { transaction: tx },
      );
      await this.rememberRates(actor, dto.rates, tx);
      await this.settle(shipment, invoice, tx);
      return (await this.toViews([payment], tx))[0];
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

  async void(actor: Principal, id: string, reason: string, meta: ClientMeta): Promise<PaymentView> {
    const view = await this.run(actor, async (tx) => {
      const found = await this.payments.findOne({
        where: { id, tenantId: actor.tenantId },
        transaction: tx,
      });
      if (!found) throw new ApiError(HttpStatus.NOT_FOUND, 'PAYMENT_NOT_FOUND');
      const shipment = await this.lockShipment(actor, found.shipmentId, tx);
      // Re-read under the shipment lock: two people may void at once.
      await found.reload({ transaction: tx });
      if (found.voidedAt) throw new ApiError(HttpStatus.CONFLICT, 'PAYMENT_ALREADY_VOIDED');
      await found.update(
        { voidedAt: new Date(), voidedBy: actor.userId, voidReason: reason },
        { transaction: tx },
      );
      const invoice = (await this.invoices.findByPk(found.invoiceId, { transaction: tx }))!;
      await this.settle(shipment, invoice, tx);
      return (await this.toViews([found], tx))[0];
    });
    await this.record(actor, 'payment.voided', id, meta, { reason });
    await this.bus.emit(actor.tenantId, 'shipment:changed', { shipmentId: view.shipment.id });
    return view;
  }

  private converted(dto: CreatePaymentDto, to: string): number {
    const amount = convert(dto.amount, dto.currency, to, dto.rates);
    if (amount === null) throw new ApiError(HttpStatus.BAD_REQUEST, 'RATE_REQUIRED');
    return amount;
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

  private async rememberRates(
    actor: Principal,
    rates: ConfirmedRate[],
    tx: Transaction,
  ): Promise<void> {
    for (const r of rates)
      await this.rates.create(
        {
          tenantId: actor.tenantId,
          fromCurrency: r.from,
          toCurrency: r.to,
          rate: r.rate,
          createdBy: actor.userId,
        },
        { transaction: tx, returning: false },
      );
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

  private async toViews(rows: Payment[], tx: Transaction): Promise<PaymentView[]> {
    if (rows.length === 0) return [];
    const [shipments, invoices, users] = await Promise.all([
      this.shipments.findAll({
        where: { id: rows.map((r) => r.shipmentId) },
        attributes: ['id', 'number', 'customerId'],
        transaction: tx,
      }),
      this.invoices.findAll({ where: { id: rows.map((r) => r.invoiceId) }, transaction: tx }),
      this.users.findAll({
        where: { id: rows.flatMap((r) => [r.createdBy, r.voidedBy ?? r.createdBy]) },
        attributes: ['id', 'fullName'],
        transaction: tx,
      }),
    ]);
    const customers = await this.customers.findAll({
      where: { id: shipments.map((s) => s.customerId) },
      attributes: ['id', 'name'],
      transaction: tx,
    });
    const nameOf = new Map(users.map((u) => [u.id, u.fullName]));

    return rows.map((r) => {
      const shipment = shipments.find((s) => s.id === r.shipmentId)!;
      return {
        id: r.id,
        shipment: {
          id: shipment.id,
          number: shipment.number,
          customerName: customers.find((c) => c.id === shipment.customerId)!.name,
        },
        amount: Number(r.amount),
        currency: r.currency,
        invoiceAmount: Number(r.invoiceAmount),
        invoiceCurrency: invoices.find((i) => i.id === r.invoiceId)!.currency,
        baseAmount: Number(r.baseAmount),
        baseCurrency: r.baseCurrency,
        rates: r.rates,
        paidOn: r.paidOn,
        note: r.note,
        createdBy: nameOf.get(r.createdBy)!,
        createdAt: r.createdAt,
        voided: r.voidedAt
          ? { at: r.voidedAt, by: nameOf.get(r.voidedBy!)!, reason: r.voidReason! }
          : null,
      };
    });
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
