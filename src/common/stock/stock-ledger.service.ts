import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { QueryTypes, type Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import {
  Airline,
  Flight,
  StockLot,
  Ticket,
  TicketLeg,
  Traveler,
  type PriceUnit,
} from '../../database/models/index.js';
import { ApiError } from '../api-error.js';
import { exact } from '../money/quantity.js';
import { toFlightSummary, type FlightSummary } from '../travel/flight-summary.js';

const lostOf = (lot: string) => `(
  SELECT coalesce(sum(x.quantity), 0) FROM stock_losses x
   WHERE x.stock_lot_id = ${lot} AND x.archived_at IS NULL)`;

/** What orders took and did not give back. */
const soldOf = (lot: string) => `((
  SELECT coalesce(sum(o.quantity), 0) FROM order_lines o WHERE o.stock_lot_id = ${lot}) - (
  SELECT coalesce(sum(r.quantity), 0) FROM order_returns r JOIN order_lines o ON o.id = r.order_line_id
   WHERE o.stock_lot_id = ${lot} AND r.archived_at IS NULL))`;

/** What is left of a row of a `StockLot` query. */
export const LEFT = `"StockLot"."quantity" - ${lostOf('"StockLot"."id"')} - ${soldOf('"StockLot"."id"')}`;

export interface LotFigures {
  lost: number;
  sold: number;
  left: number;
}

export interface StockWeight {
  weightKg: number;
  /** Pieces that are here but have no weight entered, so `weightKg` leaves them out. */
  unweighedPieces: number;
}

export interface StockTotals extends StockWeight {
  /** What the goods that are left had cost, in minor units of the company's currency. */
  cost: CurrencyAmount[];
  /** What they would bring at their suggested prices. Nothing is converted. */
  price: CurrencyAmount[];
  /** Lots that `price` leaves out because nobody suggested one. */
  unpriced: number;
}

interface CurrencyAmount {
  currency: string;
  amount: number;
}

/** What one piece or kg goes for, from the lowest to the highest of the lots. */
export interface AmountRange {
  currency: string;
  min: number;
  max: number;
}

/** What is here of one product, over all its lots. */
export interface StockedProduct {
  id: string;
  name: string;
  unit: PriceUnit;
  quantity: number;
  cost: AmountRange[];
  /** Suggested. Empty when no lot has a price. */
  price: AmountRange[];
}

interface ProductRow {
  id: string;
  name: string;
  unit: PriceUnit;
  quantity: string;
  costCurrency: string;
  costMin: string;
  costMax: string;
  priceCurrency: string | null;
  priceMin: string | null;
  priceMax: string | null;
}

function addRange(
  ranges: AmountRange[],
  currency: string | null,
  min: string | null,
  max: string | null,
) {
  if (currency === null) return;
  const known = ranges.find((r) => r.currency === currency);
  if (!known) ranges.push({ currency, min: Number(min), max: Number(max) });
  else {
    known.min = Math.min(known.min, Number(min));
    known.max = Math.max(known.max, Number(max));
  }
}

interface TotalsRow {
  costCurrency: string;
  priceCurrency: string | null;
  lots: string;
  weight: string;
  unweighed: string;
  cost: string;
  price: string | null;
}

function perCurrency(rows: { currency: string | null; amount: string | null }[]): CurrencyAmount[] {
  const amounts = new Map<string, number>();
  for (const { currency, amount } of rows)
    if (currency !== null) amounts.set(currency, (amounts.get(currency) ?? 0) + Number(amount));
  return [...amounts]
    .map(([currency, amount]) => ({ currency, amount }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}

/** The ticket goods came with. */
export interface StockSource {
  id: string;
  legId: string;
  travelerName: string;
  flight: FlightSummary;
}

/** How much of each lot is still there: always added up, never stored. Runs in the caller's tx. */
@Injectable()
export class StockLedgerService {
  constructor(
    private readonly sequelize: Sequelize,
    @InjectModel(StockLot) private readonly lots: typeof StockLot,
    @InjectModel(TicketLeg) private readonly legs: typeof TicketLeg,
  ) {}

  /**
   * The row locks keep two people from taking the same goods. Always in the same order, so that two
   * orders of the same lots wait for each other instead of failing.
   */
  async lock(tenantId: string, ids: string[], tx: Transaction): Promise<Map<string, StockLot>> {
    const wanted = [...new Set(ids)];
    const rows = await this.lots.findAll({
      where: { id: wanted, tenantId, archivedAt: null },
      order: [['id', 'ASC']],
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (rows.length !== wanted.length) throw new ApiError(HttpStatus.NOT_FOUND, 'STOCK_NOT_FOUND');
    return new Map(rows.map((r) => [r.id, r]));
  }

  async figures(ids: string[], tx: Transaction): Promise<Map<string, LotFigures>> {
    if (ids.length === 0) return new Map();
    const rows = await this.sequelize.query<Record<'id' | 'quantity' | 'lost' | 'sold', string>>(
      `SELECT s.id, s.quantity, ${lostOf('s.id')} AS lost, ${soldOf('s.id')} AS sold
         FROM stock_lots s WHERE s.id IN (:ids)`,
      { replacements: { ids }, type: QueryTypes.SELECT, transaction: tx },
    );
    return new Map(
      rows.map((r) => {
        const [lost, sold] = [Number(r.lost), Number(r.sold)];
        return [r.id, { lost, sold, left: exact(Number(r.quantity) - lost - sold) }];
      }),
    );
  }

  /** Of all that arrived and is left. Pieces weigh their share of what the whole lot weighed. */
  async totals(tenantId: string, tx: Transaction): Promise<StockTotals> {
    const rows = await this.sequelize.query<TotalsRow>(
      `SELECT l.cost_base_currency AS "costCurrency", l.price_currency AS "priceCurrency",
              count(*) AS lots,
              coalesce(sum(CASE WHEN l.unit = 'kg' THEN l.rest
                                ELSE l.rest * l.weight_kg / l.quantity END), 0) AS weight,
              coalesce(sum(l.rest) FILTER (WHERE l.unit <> 'kg' AND l.weight_kg IS NULL), 0) AS unweighed,
              sum(round(l.cost_base_amount * l.rest / l.quantity)) AS cost,
              sum(round(l.price_amount * l.rest)) AS price
         FROM (SELECT s.*, s.quantity - ${lostOf('s.id')} - ${soldOf('s.id')} AS rest
                 FROM stock_lots s
                WHERE s.tenant_id = :tenantId AND s.archived_at IS NULL
                  AND s.arrived_at IS NOT NULL) l
        WHERE l.rest > 0
        GROUP BY l.cost_base_currency, l.price_currency`,
      { replacements: { tenantId }, type: QueryTypes.SELECT, transaction: tx },
    );
    const sum = (of: (r: TotalsRow) => string | null) =>
      rows.reduce((total, r) => total + Number(of(r) ?? 0), 0);
    return {
      weightKg: exact(sum((r) => r.weight)),
      unweighedPieces: sum((r) => r.unweighed),
      cost: perCurrency(rows.map((r) => ({ currency: r.costCurrency, amount: r.cost }))),
      price: perCurrency(rows.map((r) => ({ currency: r.priceCurrency, amount: r.price }))),
      unpriced: sum((r) => (r.priceCurrency === null ? r.lots : '0')),
    };
  }

  /** Every product that arrived and is left, by name. One counted in both units is there twice. */
  async products(tenantId: string, tx: Transaction): Promise<StockedProduct[]> {
    const rows = await this.sequelize.query<ProductRow>(
      `SELECT p.id, p.name, l.unit, sum(l.rest) AS quantity,
              l.cost_currency AS "costCurrency",
              min(l.cost_amount) AS "costMin", max(l.cost_amount) AS "costMax",
              l.price_currency AS "priceCurrency",
              min(l.price_amount) AS "priceMin", max(l.price_amount) AS "priceMax"
         FROM (SELECT s.*, s.quantity - ${lostOf('s.id')} - ${soldOf('s.id')} AS rest
                 FROM stock_lots s
                WHERE s.tenant_id = :tenantId AND s.archived_at IS NULL
                  AND s.arrived_at IS NOT NULL) l
         JOIN products p ON p.id = l.product_id
        WHERE l.rest > 0
        GROUP BY p.id, p.name, l.unit, l.cost_currency, l.price_currency
        ORDER BY lower(p.name), p.id, l.unit, l.cost_currency, l.price_currency`,
      { replacements: { tenantId }, type: QueryTypes.SELECT, transaction: tx },
    );
    const products = new Map<string, StockedProduct>();
    for (const r of rows) {
      const { id, name, unit } = r;
      const key = `${id}:${unit}`;
      const product = products.get(key) ?? { id, name, unit, quantity: 0, cost: [], price: [] };
      product.quantity = exact(product.quantity + Number(r.quantity));
      addRange(product.cost, r.costCurrency, r.costMin, r.costMax);
      addRange(product.price, r.priceCurrency, r.priceMin, r.priceMax);
      products.set(key, product);
    }
    return [...products.values()];
  }

  /** By leg id. */
  async sources(
    legIds: (string | null)[],
    tx: Transaction,
  ): Promise<Map<string | null, StockSource>> {
    const legs = await this.legs.findAll({
      where: { id: legIds.filter((id) => id !== null) },
      include: [
        { model: Flight, include: [Airline] },
        { model: Ticket, include: [Traveler] },
      ],
      transaction: tx,
    });
    return new Map(
      legs.map((l) => [
        l.id,
        {
          id: l.ticketId,
          legId: l.id,
          travelerName: l.ticket.traveler.name,
          flight: toFlightSummary(l.flight),
        },
      ]),
    );
  }
}
