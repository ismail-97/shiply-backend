import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction } from 'sequelize';
import {
  Category,
  Cost,
  Customer,
  Flight,
  Invoice,
  InvoiceLine,
  Payment,
  PriceList,
  PriceListItem,
  PriceListVersion,
  Product,
  Shipment,
  ShipmentGoods,
  ShipmentItem,
  Tenant,
  TicketLeg,
  type PaymentStatus,
} from '../../database/models/index.js';
import { goodsAmount } from '../money/goods-amount.js';
import { lineAmount } from '../money/money.js';
import { matchPrice, type Route } from './match-price.js';
import type { QuoteCharge, QuoteLine, QuoteTotal, QuoteView } from './quote.types.js';

/** Without a customer only the company's default list applies. */
type PricedFor = Pick<Shipment, 'tenantId'> & { customerId?: string };

/** The sum, or null while one of the amounts is unknown. */
const sumOf = (amounts: (number | null)[]): number | null =>
  amounts.reduce((sum, n) => (sum === null || n === null ? null : sum + n), 0);

/** What a cost adds to a price in this currency. */
function chargeOf(cost: Cost, currency: string): QuoteCharge {
  const known: [string | null, string | number | null][] = [
    [cost.currency, cost.amount],
    [cost.chargeCurrency, cost.chargeAmount],
    [cost.baseCurrency, cost.baseAmount],
  ];
  const match = known.find(([c]) => c === currency);
  return { label: cost.label, amount: match ? Number(match[1]) : null };
}

/** The price itself, without the costs the customer pays on top. */
export const priceOf = (quote: QuoteView): number | null =>
  sumOf([...quote.lines.map((l) => l.amount), ...quote.adjustments.map((a) => a.amount)]);

export function paymentStatusOf(paid: number, due: number | null): PaymentStatus {
  if (paid <= 0) return 'unpaid';
  return due !== null && paid >= due ? 'paid' : 'partial';
}

export const today = () => new Date().toISOString().slice(0, 10);

/**
 * Prices one shipment: from its invoice once frozen, otherwise live from the applicable lists and
 * whatever was entered by hand. Callers check that the reader may see this shipment.
 */
@Injectable()
export class QuoteService {
  constructor(
    @InjectModel(Cost) private readonly costs: typeof Cost,
    @InjectModel(Customer) private readonly customers: typeof Customer,
    @InjectModel(Invoice) private readonly invoices: typeof Invoice,
    @InjectModel(InvoiceLine) private readonly invoiceLines: typeof InvoiceLine,
    @InjectModel(Payment) private readonly payments: typeof Payment,
    @InjectModel(PriceList) private readonly lists: typeof PriceList,
    @InjectModel(PriceListVersion) private readonly versions: typeof PriceListVersion,
    @InjectModel(PriceListItem) private readonly prices: typeof PriceListItem,
    @InjectModel(ShipmentItem) private readonly items: typeof ShipmentItem,
    @InjectModel(ShipmentGoods) private readonly goods: typeof ShipmentGoods,
    @InjectModel(TicketLeg) private readonly legs: typeof TicketLeg,
    @InjectModel(Tenant) private readonly tenants: typeof Tenant,
  ) {}

  liveInvoice(shipmentId: string, tx: Transaction): Promise<Invoice | null> {
    return this.invoices.findOne({ where: { shipmentId, voidedAt: null }, transaction: tx });
  }

  async quote(shipment: Shipment, tx: Transaction): Promise<QuoteView> {
    const invoice = await this.liveInvoice(shipment.id, tx);
    if (invoice) return this.frozen(shipment, invoice, tx);
    return (await this.live([shipment], tx)).get(shipment.id)!;
  }

  /** The totals `quote` gives, for a list of shipments of one company. */
  async totals(shipments: Shipment[], tx: Transaction): Promise<Map<string, QuoteTotal>> {
    const invoices = await this.invoices.findAll({
      where: { shipmentId: shipments.map((s) => s.id), voidedAt: null },
      attributes: ['shipmentId', 'currency', 'total'],
      transaction: tx,
    });
    const costs = await this.costsOf(
      invoices.map((i) => i.shipmentId),
      tx,
    );
    const totals = new Map<string, QuoteTotal>(
      invoices.map((i) => {
        const charges = this.chargesOf(i.shipmentId, i.currency, costs);
        const total = sumOf([Number(i.total), ...charges.map((c) => c.amount)]);
        return [i.shipmentId, { currency: i.currency, locked: true, total }];
      }),
    );
    const open = shipments.filter((s) => !totals.has(s.id));
    for (const [id, { currency, total }] of await this.live(open, tx))
      totals.set(id, { currency, locked: false, total });
    return totals;
  }

  /** What is still owed on each of one company's shipments; null while something has no price. */
  async balances(
    shipments: Shipment[],
    tx: Transaction,
  ): Promise<Map<string, { currency: string; balance: number | null }>> {
    const totals = await this.totals(shipments, tx);
    // Payments that count always belong to the invoice in force: it is voided with the last one.
    const payments = await this.payments.findAll({
      where: { shipmentId: shipments.map((s) => s.id), voidedAt: null },
      attributes: ['shipmentId', 'invoiceAmount'],
      transaction: tx,
    });
    const paid = new Map<string, number>();
    for (const p of payments)
      paid.set(p.shipmentId!, (paid.get(p.shipmentId!) ?? 0) + Number(p.invoiceAmount));
    return new Map(
      [...totals].map(([id, { currency, total }]) => [
        id,
        { currency, balance: total === null ? null : total - (paid.get(id) ?? 0) },
      ]),
    );
  }

  /** What a customer's shipments are priced in by default, and the company's own currency. */
  async currencyFor(
    customer: PricedFor,
    tx: Transaction,
  ): Promise<{ currency: string; baseCurrency: string }> {
    const { tenantId, customerId } = customer;
    const lists = await this.applicableLists(tenantId, [customerId], tx);
    const baseCurrency = await this.baseOf(tenantId, tx);
    return { currency: lists.get(customerId)![0]?.currency ?? baseCurrency, baseCurrency };
  }

  /** What the customer owes in all: the invoice and the costs on its shipment. */
  async dueOn(invoice: Invoice, tx: Transaction): Promise<number | null> {
    const costs = await this.costsOf([invoice.shipmentId], tx);
    const charges = this.chargesOf(invoice.shipmentId, invoice.currency, costs);
    return sumOf([Number(invoice.total), ...charges.map((c) => c.amount)]);
  }

  /** Sum of what live payments settle on an invoice. */
  async paidOn(invoiceId: string, tx: Transaction): Promise<number> {
    const sum = await this.payments.sum('invoiceAmount', {
      where: { invoiceId, voidedAt: null },
      transaction: tx,
    });
    return Number(sum ?? 0);
  }

  private async frozen(shipment: Shipment, invoice: Invoice, tx: Transaction): Promise<QuoteView> {
    const rows = await this.invoiceLines.findAll({
      where: { invoiceId: invoice.id },
      order: [['position', 'ASC']],
      transaction: tx,
    });
    const costs = await this.costsOf([shipment.id], tx);
    const charges = this.chargesOf(shipment.id, invoice.currency, costs);
    const total = sumOf([Number(invoice.total), ...charges.map((c) => c.amount)]);
    const paid = await this.paidOn(invoice.id, tx);
    return {
      currency: invoice.currency,
      locked: true,
      invoiceNumber: invoice.number,
      lines: rows
        .filter((r) => r.kind !== 'adjustment')
        .map((r) => ({
          kind: r.kind as QuoteLine['kind'],
          categoryId: null,
          categoryName: r.label,
          description: r.description,
          quantity: Number(r.quantity),
          weightKg: r.weightKg === null ? null : Number(r.weightKg),
          unit: r.unit,
          unitAmount: r.unitAmount === null ? null : Number(r.unitAmount),
          amount: Number(r.amount),
          manual: false,
        })),
      adjustments: rows
        .filter((r) => r.kind === 'adjustment')
        .map((r) => ({ label: r.label, amount: Number(r.amount) })),
      charges,
      total,
      paid,
      balance: total === null ? null : total - paid,
      paymentStatus: shipment.paymentStatus,
    };
  }

  /** Prices any number of one company's shipments with the same few queries. */
  private async live(shipments: Shipment[], tx: Transaction): Promise<Map<string, QuoteView>> {
    if (shipments.length === 0) return new Map();
    const { tenantId } = shipments[0];
    const ids = shipments.map((s) => s.id);
    const items = await this.items.findAll({
      where: { shipmentId: ids },
      include: [Category],
      order: [['position', 'ASC']],
      transaction: tx,
    });
    const goods = await this.goodsLines(ids, tx);
    const costs = await this.costsOf(ids, tx);
    const listsOf = await this.applicableLists(
      tenantId,
      shipments.map((s) => s.customerId),
      tx,
    );
    const books = await this.currentPrices([...new Set([...listsOf.values()].flat())], tx);
    const routes = await this.routesOf(
      shipments.map((s) => s.ticketLegId),
      tx,
    );
    const base = await this.baseOf(tenantId, tx);

    return new Map(
      shipments.map((s) => {
        const lists = listsOf.get(s.customerId)!;
        const currency = s.manualPricing?.currency ?? s.goodsCurrency ?? lists[0]?.currency ?? base;
        const usable = lists.filter((l) => l.currency === currency);
        const own = items.filter((i) => i.shipmentId === s.id);
        const prices = usable.map((l) => books.get(l.id) ?? []);
        const lines = [
          ...this.itemLines(s, own, prices, routes.get(s.ticketLegId)!),
          ...(goods.get(s.id) ?? []),
        ];
        return [s.id, this.liveView(s, currency, lines, this.chargesOf(s.id, currency, costs))];
      }),
    );
  }

  private itemLines(
    shipment: Shipment,
    items: ShipmentItem[],
    books: PriceListItem[][],
    route: Route,
  ): QuoteLine[] {
    return items.map((i) => {
      const override = shipment.manualPricing?.overrides.find((o) => o.categoryId === i.categoryId);
      const price = override ?? matchPrice(books, i.categoryId, route);
      const unitAmount = price ? Number(price.amount) : null;
      return {
        kind: 'item',
        categoryId: i.categoryId,
        categoryName: i.category.name,
        description: i.description,
        quantity: i.quantity,
        weightKg: Number(i.weightKg),
        unit: price?.unit ?? null,
        unitAmount,
        amount: price ? lineAmount(price.unit, unitAmount!, i.quantity, i.weightKg) : null,
        manual: !!override,
      };
    });
  }

  private liveView(
    shipment: Shipment,
    currency: string,
    lines: QuoteLine[],
    charges: QuoteCharge[],
  ): QuoteView {
    const adjustments = shipment.manualPricing?.adjustments ?? [];
    const total = sumOf([...lines, ...adjustments, ...charges].map((l) => l.amount));
    return {
      currency,
      locked: false,
      invoiceNumber: null,
      lines,
      adjustments,
      charges,
      total,
      paid: 0,
      balance: total,
      paymentStatus: shipment.paymentStatus,
    };
  }

  private costsOf(shipmentIds: string[], tx: Transaction): Promise<Cost[]> {
    return this.costs.findAll({
      where: { shipmentId: shipmentIds, archivedAt: null },
      order: [['createdAt', 'ASC']],
      transaction: tx,
    });
  }

  private chargesOf(shipmentId: string, currency: string, costs: Cost[]): QuoteCharge[] {
    return costs.filter((c) => c.shipmentId === shipmentId).map((c) => chargeOf(c, currency));
  }

  private async goodsLines(ids: string[], tx: Transaction): Promise<Map<string, QuoteLine[]>> {
    const rows = await this.goods.findAll({
      where: { shipmentId: ids },
      include: [{ model: Product, attributes: ['name'] }],
      order: [['position', 'ASC']],
      transaction: tx,
    });
    const lines = new Map<string, QuoteLine[]>();
    for (const g of rows)
      lines.set(g.shipmentId, [
        ...(lines.get(g.shipmentId) ?? []),
        {
          kind: 'goods',
          categoryId: null,
          categoryName: g.product.name,
          description: null,
          quantity: Number(g.quantity),
          weightKg: g.weightKg === null ? null : Number(g.weightKg),
          unit: g.unit,
          unitAmount: Number(g.priceAmount),
          amount: goodsAmount(Number(g.priceAmount), g.quantity),
          manual: false,
        },
      ]);
    return lines;
  }

  private async baseOf(tenantId: string, tx: Transaction): Promise<string> {
    return (await this.tenants.findByPk(tenantId, { transaction: tx }))!.baseCurrency;
  }

  /** For each customer their own list first, then the company's default. */
  private async applicableLists<C extends string | undefined>(
    tenantId: string,
    customerIds: C[],
    tx: Transaction,
  ): Promise<Map<C, PriceList[]>> {
    const customers = await this.customers.findAll({
      where: { id: customerIds.filter((id) => id !== undefined) },
      attributes: ['id', 'priceListId'],
      transaction: tx,
    });
    const listOf = new Map(customers.map((c) => [c.id, c.priceListId]));
    const own = [...listOf.values()].filter((id) => id !== null);
    const rows = await this.lists.findAll({
      where: { tenantId, archivedAt: null, [Op.or]: [{ isDefault: true }, { id: own }] },
      transaction: tx,
    });
    const fallback = rows.find((l) => l.isDefault);
    return new Map(
      customerIds.map((id) => {
        const theirs = id && rows.find((l) => l.id === listOf.get(id));
        return [id, [...new Set([theirs || undefined, fallback])].filter((l) => l !== undefined)];
      }),
    );
  }

  /** The items of each list's version in force today, by list. */
  private async currentPrices(
    lists: PriceList[],
    tx: Transaction,
  ): Promise<Map<string, PriceListItem[]>> {
    const versions = await this.versions.findAll({
      where: { priceListId: lists.map((l) => l.id), effectiveFrom: { [Op.lte]: today() } },
      attributes: ['id', 'priceListId'],
      order: [
        ['effectiveFrom', 'DESC'],
        ['createdAt', 'DESC'],
      ],
      transaction: tx,
    });
    const newest = new Map<string, string>();
    for (const v of versions) if (!newest.has(v.priceListId)) newest.set(v.priceListId, v.id);
    const prices = await this.prices.findAll({
      where: { versionId: [...newest.values()] },
      transaction: tx,
    });
    return new Map(
      [...newest].map(([listId, id]) => [listId, prices.filter((p) => p.versionId === id)]),
    );
  }

  private async routesOf(legIds: string[], tx: Transaction): Promise<Map<string, Route>> {
    const legs = await this.legs.findAll({
      where: { id: legIds },
      include: [Flight],
      transaction: tx,
    });
    return new Map(
      legs.map((l) => [
        l.id,
        { origin: l.flight.originCountry, destination: l.flight.destinationCountry },
      ]),
    );
  }
}
