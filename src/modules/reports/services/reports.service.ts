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
  Invoice,
  Shipment,
  Tenant,
  TicketLeg,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { MonthReportQuery, TripReportQuery } from '../schemas/reports.schemas.js';
import type {
  Missing,
  MonthReport,
  TripDetail,
  TripReport,
  TripShipment,
} from '../types/reports.types.js';
import { TRIPS } from './trip-query.js';

/** pg returns bigint and numeric as strings. */
interface TripRow {
  ticket_id: string;
  traveler_name: string;
  booking_ref: string | null;
  departs_at: Date;
  route: string;
  shipments: string;
  awaiting: string;
  revenue: string;
  collected: string;
  share: string | null;
  other_costs: string;
  shipment_costs: string;
  goods_costs: string;
  missing: Missing[];
  total: string;
}

type MonthRow = Record<
  | 'trips'
  | 'incomplete'
  | 'awaiting'
  | 'revenue'
  | 'collected'
  | 'share'
  | 'other_costs'
  | 'shipment_costs'
  | 'goods_costs'
  | 'total',
  string | null
> & { month: string };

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
    @InjectModel(Invoice) private readonly invoices: typeof Invoice,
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
           count(*) OVER () AS total
         FROM trips GROUP BY month ORDER BY month DESC LIMIT :limit OFFSET :offset`,
        { tenantId: actor.tenantId, base, limit, offset: (page - 1) * limit },
        tx,
      );
      return {
        baseCurrency: base,
        items: rows.map((r) => {
          const revenue = Number(r.revenue ?? 0);
          const ticketShare = Number(r.share ?? 0);
          const otherCosts = Number(r.other_costs ?? 0);
          const shipmentCosts = Number(r.shipment_costs ?? 0);
          const goodsCosts = Number(r.goods_costs ?? 0);
          return {
            month: r.month,
            trips: Number(r.trips),
            incomplete: Number(r.incomplete),
            awaiting: Number(r.awaiting),
            revenue,
            collected: Number(r.collected ?? 0),
            ticketShare,
            otherCosts,
            shipmentCosts,
            goodsCosts,
            profit: revenue - ticketShare - otherCosts - shipmentCosts - goodsCosts,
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
      };
    });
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
    const invoices = await this.invoices.findAll({
      where: { shipmentId: rows.map((r) => r.id), voidedAt: null },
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
      const invoice = invoices.find((i) => i.shipmentId === s.id);
      const quote = invoice ? null : await this.quotes.quote(s, tx);
      result.push({
        id: s.id,
        number: s.number,
        customerName: customers.find((c) => c.id === s.customerId)!.name,
        invoiced: invoice
          ? {
              currency: invoice.currency,
              total: Number(invoice.total),
              paid: await this.quotes.paidOn(invoice.id, tx),
            }
          : null,
        estimate: quote ? { currency: quote.currency, total: quote.total } : null,
        costs: costsOf(s.id),
      });
    }
    return result;
  }

  private tripOf(r: TripRow): TripReport {
    const revenue = Number(r.revenue);
    const ticketShare = Number(r.share ?? 0);
    const otherCosts = Number(r.other_costs);
    const shipmentCosts = Number(r.shipment_costs);
    const goodsCosts = Number(r.goods_costs);
    return {
      ticketId: r.ticket_id,
      travelerName: r.traveler_name,
      bookingRef: r.booking_ref,
      departsAt: formatLocalTime(r.departs_at),
      route: r.route,
      shipments: Number(r.shipments),
      awaiting: Number(r.awaiting),
      revenue,
      collected: Number(r.collected),
      ticketShare,
      otherCosts,
      shipmentCosts,
      goodsCosts,
      profit: r.missing.length
        ? null
        : revenue - ticketShare - otherCosts - shipmentCosts - goodsCosts,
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
