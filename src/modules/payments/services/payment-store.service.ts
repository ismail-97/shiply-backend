import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import type { Transaction } from 'sequelize';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError, type ErrorCode } from '../../../common/api-error.js';
import { convert } from '../../../common/money/money.js';
import {
  Customer,
  ExchangeRate,
  Invoice,
  Order,
  Payment,
  Shipment,
  Tenant,
  User,
  type PaymentKind,
} from '../../../database/models/index.js';
import type { CreatePaymentDto } from '../schemas/payments.schemas.js';
import type { PaymentView } from '../types/payments.types.js';

/** How far a converted payment may exceed the balance and still count as paying it off. */
const ROUNDING_SLACK = 0.005;

type Target = { shipmentId: string; invoiceId: string } | { orderId: string; kind: PaymentKind };

/** What payments of shipments and of orders have in common. Runs in the caller's tenant tx. */
@Injectable()
export class PaymentStore {
  constructor(
    @InjectModel(Payment) private readonly payments: typeof Payment,
    @InjectModel(Invoice) private readonly invoices: typeof Invoice,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    @InjectModel(Order) private readonly orders: typeof Order,
    @InjectModel(Customer) private readonly customers: typeof Customer,
    @InjectModel(ExchangeRate) private readonly rates: typeof ExchangeRate,
    @InjectModel(Tenant) private readonly tenants: typeof Tenant,
    @InjectModel(User) private readonly users: typeof User,
  ) {}

  /** What the money settles of a balance in `currency`; `tooMuch` when it is more than that. */
  settles(dto: CreatePaymentDto, currency: string, balance: number, tooMuch: ErrorCode): number {
    const amount = this.converted(dto, currency);
    const slack = dto.currency === currency ? 0 : Math.floor(balance * ROUNDING_SLACK);
    if (balance <= 0 || amount > balance + slack || amount <= 0)
      throw new ApiError(HttpStatus.CONFLICT, tooMuch);
    return Math.min(amount, balance);
  }

  /** `settled` is in the currency of the invoice or order. Its rates are offered again next time. */
  async save(
    { tenantId, userId }: Principal,
    target: Target,
    dto: CreatePaymentDto,
    settled: number,
    tx: Transaction,
  ): Promise<Payment> {
    const { baseCurrency } = (await this.tenants.findByPk(tenantId, { transaction: tx }))!;
    const payment = await this.payments.create(
      {
        tenantId,
        ...target,
        amount: dto.amount,
        currency: dto.currency,
        invoiceAmount: settled,
        baseAmount: this.converted(dto, baseCurrency),
        baseCurrency,
        rates: dto.rates,
        paidOn: dto.paidOn,
        note: dto.note,
        createdBy: userId,
      },
      { transaction: tx },
    );
    for (const r of dto.rates)
      await this.rates.create(
        { tenantId, fromCurrency: r.from, toCurrency: r.to, rate: r.rate, createdBy: userId },
        { transaction: tx, returning: false },
      );
    return payment;
  }

  async view(payment: Payment, tx: Transaction): Promise<PaymentView> {
    return (await this.views([payment], tx))[0];
  }

  async views(rows: Payment[], tx: Transaction): Promise<PaymentView[]> {
    if (rows.length === 0) return [];
    const given = (ids: (string | null)[]) => ids.filter((id) => id !== null);
    const attributes = ['id', 'number', 'customerId'];
    const shipments = await this.shipments.findAll({
      where: { id: given(rows.map((r) => r.shipmentId)) },
      attributes,
      transaction: tx,
    });
    const orders = await this.orders.findAll({
      where: { id: given(rows.map((r) => r.orderId)) },
      attributes: [...attributes, 'currency'],
      transaction: tx,
    });
    const invoices = await this.invoices.findAll({
      where: { id: given(rows.map((r) => r.invoiceId)) },
      transaction: tx,
    });
    const users = await this.users.findAll({
      where: { id: rows.flatMap((r) => [r.createdBy, r.voidedBy ?? r.createdBy]) },
      attributes: ['id', 'fullName'],
      transaction: tx,
    });
    const customers = await this.customers.findAll({
      where: { id: [...shipments, ...orders].map((s) => s.customerId) },
      attributes: ['id', 'name'],
      transaction: tx,
    });
    const nameOf = new Map(users.map((u) => [u.id, u.fullName]));
    const summary = (row: Shipment | Order | undefined) =>
      row
        ? {
            id: row.id,
            number: row.number,
            customerName: customers.find((c) => c.id === row.customerId)!.name,
          }
        : null;

    return rows.map((r) => {
      const order = orders.find((o) => o.id === r.orderId);
      const invoice = invoices.find((i) => i.id === r.invoiceId);
      return {
        id: r.id,
        kind: r.kind,
        shipment: summary(shipments.find((s) => s.id === r.shipmentId)),
        order: summary(order),
        amount: Number(r.amount),
        currency: r.currency,
        invoiceAmount: Number(r.invoiceAmount),
        invoiceCurrency: (invoice ?? order)!.currency,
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

  private converted(dto: CreatePaymentDto, to: string): number {
    const amount = convert(dto.amount, dto.currency, to, dto.rates);
    if (amount === null) throw new ApiError(HttpStatus.BAD_REQUEST, 'RATE_REQUIRED');
    return amount;
  }
}
