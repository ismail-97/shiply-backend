import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { QueryTypes, type Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { Paginated } from '../../../common/pagination/index.js';
import { escapeLike } from '../../../common/pagination/utils/paginate.js';
import { QuoteService } from '../../../common/pricing/quote.service.js';
import { formatLocalTime } from '../../../common/travel/local-time.js';
import {
  Cost,
  Customer,
  Shipment,
  Tenant,
  TicketLeg,
  type PriceUnit,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { MonthReportQuery, TripReportQuery } from '../schemas/reports.schemas.js';
import type {
  LooseStockMonth,
  LooseStockTotals,
  Missing,
  MonthReport,
  TripDetail,
  TripReport,
  TripShipment,
  TripStock,
} from '../types/reports.types.js';
import { STOCK } from './stock-query.js';
import { TRIPS } from './trip-query.js';

/** The sums a trip and a month have in common. pg returns bigint and numeric as strings. */
type AmountColumn =
  | 'revenue'
  | 'collected'
  | 'share'
  | 'other_costs'
  | 'shipment_costs'
  | 'goods_costs'
  | 'goods_revenue'
  | 'stock_revenue'
  | 'stock_costs'
  | 'stock_losses'
  | 'stock_open_cost';

interface TripRow extends Record<AmountColumn, string | null> {
  ticket_id: string;
  traveler_name: string;
  booking_ref: string | null;
  departs_at: Date;
  route: string;
  shipments: string;
  awaiting: string;
  stock_open: boolean;
  missing: Missing[];
  total: string;
}

type MonthRow = Record<AmountColumn, string | null> &
  Record<'month' | 'trips' | 'incomplete' | 'open' | 'awaiting' | 'total', string>;

type LooseRow = Record<'revenue' | 'collected' | 'costs' | 'losses' | 'incomplete', string | null>;

interface StockRow extends Record<
  | 'id'
  | 'product_name'
  | 'quantity'
  | 'sold'
  | 'lost'
  | 'open'
  | 'unpaid'
  | 'revenue'
  | 'sold_cost'
  | 'lost_cost',
  string
> {
  unit: PriceUnit;
}

/** Sums over sales and losses of stock without a ticket. */
const LOOSE_SUMS = `
  sum(revenue) FILTER (WHERE known) AS revenue,
  sum(collected) FILTER (WHERE known) AS collected,
  sum(cost) FILTER (WHERE known AND kind = 'sold') AS costs,
  sum(cost) FILTER (WHERE known AND kind = 'lost') AS losses,
  count(*) FILTER (WHERE NOT known) AS incomplete`;
const LOOSE_MOVES = `(SELECT *, revenue IS NOT NULL AND cost IS NOT NULL AS known
  FROM stock_moves WHERE ticket_leg_id IS NULL) m`;

/** What every report subtracts from its revenue. */
const profitOf = (r: ReturnType<typeof amountsOf>) =>
  r.revenue -
  r.ticketShare -
  r.otherCosts -
  r.shipmentCosts -
  r.goodsCosts -
  r.stockCosts -
  r.stockLosses;

const amountsOf = (r: Record<AmountColumn, string | null>) => ({
  revenue: Number(r.revenue ?? 0),
  collected: Number(r.collected ?? 0),
  ticketShare: Number(r.share ?? 0),
  otherCosts: Number(r.other_costs ?? 0),
  shipmentCosts: Number(r.shipment_costs ?? 0),
  goodsCosts: Number(r.goods_costs ?? 0),
  goodsRevenue: Number(r.goods_revenue ?? 0),
  stockRevenue: Number(r.stock_revenue ?? 0),
  stockCosts: Number(r.stock_costs ?? 0),
  stockLosses: Number(r.stock_losses ?? 0),
  stockOpenCosts: Number(r.stock_open_cost ?? 0),
});

const metaOf = (page: number, limit: number, total: number) => {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return { page, limit, total, totalPages, hasMore: page < totalPages };
};

/** Profit per trip and per month of departure. Owner and admin only. */
@Injectable()
export class ReportsService {
  constructor(
    private readonly db: TenantDb,
    private readonly sequelize: Sequelize,
    private readonly quotes: QuoteService,
    @InjectModel(Tenant) private readonly tenants: typeof Tenant,
    @InjectModel(TicketLeg) private readonly legs: typeof TicketLeg,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    @InjectModel(Customer) private readonly customers: typeof Customer,
    @InjectModel(Cost) private readonly costs: typeof Cost,
  ) {}

  trips(
    actor: Principal,
    query: TripReportQuery,
  ): Promise<Paginated<TripReport> & { baseCurrency: string }> {
    const { page, limit, q, month } = query;
    const direction = query.sort && query.order === 'asc' ? 'ASC' : 'DESC';
    return this.run(actor, async (tx) => {
      const base = await this.baseOf(actor, tx);
      const filters = [
        month ? 'month = :month' : null,
        q ? '(traveler_name ILIKE :q OR booking_ref ILIKE :q)' : null,
      ].filter(Boolean);
      const rows = await this.select<TripRow>(
        `${TRIPS} SELECT *, count(*) OVER () AS total FROM trips
         ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
         ORDER BY departs_at ${direction}, ticket_id LIMIT :limit OFFSET :offset`,
        {
          tenantId: actor.tenantId,
          base,
          month: month ?? null,
          q: q ? `%${escapeLike(q)}%` : null,
          limit,
          offset: (page - 1) * limit,
        },
        tx,
      );
      return {
        baseCurrency: base,
        items: rows.map((r) => this.tripOf(r)),
        meta: metaOf(page, limit, Number(rows[0]?.total ?? 0)),
      };
    });
  }

  months(
    actor: Principal,
    { page, limit }: MonthReportQuery,
  ): Promise<Paginated<MonthReport> & { baseCurrency: string }> {
    return this.run(actor, async (tx) => {
      const base = await this.baseOf(actor, tx);
      const complete = `FILTER (WHERE cardinality(missing) = 0)`;
      const rows = await this.select<MonthRow>(
        `${TRIPS} SELECT month,
           count(*) ${complete} AS trips,
           count(*) FILTER (WHERE cardinality(missing) > 0) AS incomplete,
           sum(awaiting) AS awaiting,
           sum(revenue) ${complete} AS revenue,
           sum(collected) ${complete} AS collected,
           sum(share) ${complete} AS share,
           sum(other_costs) ${complete} AS other_costs,
           sum(shipment_costs) ${complete} AS shipment_costs,
           sum(goods_costs) ${complete} AS goods_costs,
           sum(goods_revenue) ${complete} AS goods_revenue,
           sum(stock_revenue) ${complete} AS stock_revenue,
           sum(stock_costs) ${complete} AS stock_costs,
           sum(stock_losses) ${complete} AS stock_losses,
           sum(stock_open_cost) ${complete} AS stock_open_cost,
           count(*) FILTER (WHERE cardinality(missing) = 0 AND stock_open) AS open,
           count(*) OVER () AS total
         FROM trips GROUP BY month ORDER BY month DESC LIMIT :limit OFFSET :offset`,
        { tenantId: actor.tenantId, base, limit, offset: (page - 1) * limit },
        tx,
      );
      return {
        baseCurrency: base,
        items: rows.map((r) => {
          const amounts = amountsOf(r);
          return {
            month: r.month,
            trips: Number(r.trips),
            incomplete: Number(r.incomplete),
            open: Number(r.open),
            awaiting: Number(r.awaiting),
            ...amounts,
            profit: profitOf(amounts),
          };
        }),
        meta: metaOf(page, limit, Number(rows[0]?.total ?? 0)),
      };
    });
  }

  trip(actor: Principal, ticketId: string): Promise<TripDetail> {
    return this.run(actor, async (tx) => {
      const base = await this.baseOf(actor, tx);
      const [row] = await this.select<TripRow>(
        `${TRIPS} SELECT * FROM trips WHERE ticket_id = :ticketId`,
        { tenantId: actor.tenantId, base, ticketId },
        tx,
      );
      if (!row) throw new ApiError(HttpStatus.NOT_FOUND, 'TICKET_NOT_FOUND');
      return {
        ...this.tripOf(row),
        baseCurrency: base,
        items: await this.shipmentsOf(actor, ticketId, base, tx),
        stock: await this.stockOf(actor, ticketId, base, tx),
      };
    });
  }

  /** Stock without a ticket has no trip to count in: its profit is on its own, by month of sale. */
  looseStock(
    actor: Principal,
    { page, limit }: MonthReportQuery,
  ): Promise<Paginated<LooseStockMonth> & { baseCurrency: string; totals: LooseStockTotals }> {
    return this.run(actor, async (tx) => {
      const base = await this.baseOf(actor, tx);
      const bound = { tenantId: actor.tenantId, base };
      const rows = await this.select<LooseRow & { month: string; total: string }>(
        `WITH ${STOCK} SELECT month, ${LOOSE_SUMS}, count(*) OVER () AS total
         FROM ${LOOSE_MOVES} GROUP BY month ORDER BY month DESC LIMIT :limit OFFSET :offset`,
        { ...bound, limit, offset: (page - 1) * limit },
        tx,
      );
      const [all] = await this.select<LooseRow & { open: string | null; unrated: string }>(
        `WITH ${STOCK} SELECT ${LOOSE_SUMS},
           (SELECT sum(open_cost) FROM stock_lines WHERE ticket_leg_id IS NULL) AS open,
           (SELECT count(*) FROM stock_lines WHERE ticket_leg_id IS NULL AND unrated) AS unrated
         FROM ${LOOSE_MOVES}`,
        bound,
        tx,
      );
      return {
        baseCurrency: base,
        items: rows.map((r) => ({ month: r.month, ...this.looseOf(r) })),
        totals: {
          ...this.looseOf(all),
          openCosts: Number(all.open ?? 0),
          incomplete: Number(all.unrated),
        },
        meta: metaOf(page, limit, Number(rows[0]?.total ?? 0)),
      };
    });
  }

  private looseOf(r: LooseRow) {
    const [revenue, costs, losses] = [r.revenue, r.costs, r.losses].map((n) => Number(n ?? 0));
    return {
      revenue,
      collected: Number(r.collected ?? 0),
      costs,
      losses,
      profit: revenue - costs - losses,
      incomplete: Number(r.incomplete ?? 0),
    };
  }

  private async stockOf(
    actor: Principal,
    ticketId: string,
    base: string,
    tx: Transaction,
  ): Promise<TripStock[]> {
    const rows = await this.select<StockRow>(
      `WITH ${STOCK} SELECT k.*, p.name AS product_name
         FROM stock_lines k
         JOIN ticket_legs l ON l.id = k.ticket_leg_id
         JOIN products p ON p.id = k.product_id
        WHERE l.ticket_id = :ticketId ORDER BY k.created_at, k.id`,
      { tenantId: actor.tenantId, base, ticketId },
      tx,
    );
    return rows.map((r) => ({
      id: r.id,
      productName: r.product_name,
      unit: r.unit,
      quantity: Number(r.quantity),
      sold: Number(r.sold),
      lost: Number(r.lost),
      open: Number(r.open),
      unpaid: Number(r.unpaid),
      revenue: Number(r.revenue),
      cost: Number(r.sold_cost),
      lostCost: Number(r.lost_cost),
    }));
  }

  private async shipmentsOf(
    actor: Principal,
    ticketId: string,
    base: string,
    tx: Transaction,
  ): Promise<TripShipment[]> {
    const legs = await this.legs.findAll({
      where: { ticketId },
      attributes: ['id'],
      transaction: tx,
    });
    const rows = await this.shipments.findAll({
      where: {
        tenantId: actor.tenantId,
        ticketLegId: legs.map((l) => l.id),
        archivedAt: null,
      },
      order: [['number', 'ASC']],
      transaction: tx,
    });
    const customers = await this.customers.findAll({
      where: { id: rows.map((r) => r.customerId) },
      attributes: ['id', 'name'],
      transaction: tx,
    });
    const costs = await this.costs.findAll({
      where: { shipmentId: rows.map((r) => r.id), archivedAt: null },
      transaction: tx,
    });
    const costsOf = (shipmentId: string) =>
      costs
        .filter((c) => c.shipmentId === shipmentId)
        .reduce((sum, c) => {
          if (c.currency === base) return sum + Number(c.amount);
          return c.baseCurrency === base ? sum + Number(c.baseAmount) : sum;
        }, 0);

    const result: TripShipment[] = [];
    for (const s of rows) {
      const { currency, locked, total, paid } = await this.quotes.quote(s, tx);
      result.push({
        id: s.id,
        number: s.number,
        customerName: customers.find((c) => c.id === s.customerId)!.name,
        invoiced: locked ? { currency, total, paid } : null,
        estimate: locked ? null : { currency, total },
        costs: costsOf(s.id),
      });
    }
    return result;
  }

  private tripOf(r: TripRow): TripReport {
    const amounts = amountsOf(r);
    return {
      ticketId: r.ticket_id,
      travelerName: r.traveler_name,
      bookingRef: r.booking_ref,
      departsAt: formatLocalTime(r.departs_at),
      route: r.route,
      shipments: Number(r.shipments),
      awaiting: Number(r.awaiting),
      ...amounts,
      stockOpen: r.stock_open,
      profit: r.missing.length ? null : profitOf(amounts),
      missing: r.missing,
    };
  }

  private async baseOf(actor: Principal, tx: Transaction): Promise<string> {
    return (await this.tenants.findByPk(actor.tenantId, { transaction: tx }))!.baseCurrency;
  }

  private select<T extends object>(
    sql: string,
    replacements: Record<string, unknown>,
    tx: Transaction,
  ): Promise<T[]> {
    return this.sequelize.query<T>(sql, {
      replacements,
      type: QueryTypes.SELECT,
      transaction: tx,
    });
  }

  private run<T>(actor: Principal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, work);
  }
}
