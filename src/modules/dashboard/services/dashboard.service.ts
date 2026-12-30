import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, QueryTypes, type Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import type { Principal } from '../../auth/auth.types.js';
import {
  visibleShipments,
  visibleShipmentsSql,
} from '../../../common/permissions/utils/visible-shipments.js';
import { QuoteService } from '../../../common/pricing/quote.service.js';
import { SHIPMENT_STATUSES, Shipment, type PaymentStatus } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { FlightsService } from '../../flights/services/flights.service.js';
import type { FlightView } from '../../flights/types/flights.types.js';
import type { DashboardQuery } from '../schemas/dashboard.schemas.js';
import type { DashboardFlight, DashboardView, OpenStatus, Owed } from '../types/dashboard.types.js';

/** Each half of the dashboard grows to this many flights. */
const MAX_UPCOMING = 10;
const RECENT = 10;

const OPEN_STATUSES = SHIPMENT_STATUSES.filter((s): s is OpenStatus => s !== 'delivered');

/** What the staff landing page shows: flights to prepare for, and where the shipments stand. */
@Injectable()
export class DashboardService {
  constructor(
    private readonly db: TenantDb,
    private readonly sequelize: Sequelize,
    private readonly flights: FlightsService,
    private readonly quotes: QuoteService,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
  ) {}

  get(actor: Principal, { today }: DashboardQuery): Promise<DashboardView> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, async (tx) => {
      // One connection per transaction: the queries run one after another.
      const soon = await this.flights.fromDay(tx, today, 'from', MAX_UPCOMING);
      const recent = await this.flights.fromDay(tx, today, 'before', RECENT);
      const flightIds = [...soon, ...recent].map((f) => f.id);
      const shipmentsOf = await this.shipmentsPerFlight(actor, flightIds, tx);
      const byStatus = await this.countByStatus(actor, tx);
      const collect = await this.toCollect(actor, tx);
      const view = (f: FlightView): DashboardFlight => ({
        id: f.id,
        flightNumber: f.flightNumber,
        airlineName: f.airline.name,
        originCity: f.originCity,
        destinationCity: f.destinationCity,
        departsAt: f.departsAt,
        travelers: f.travelers,
        shipments: shipmentsOf.get(f.id) ?? 0,
        loadKg: f.loadKg,
        capacityKg: f.capacityKg,
      });
      return { soon: soon.map(view), recent: recent.map(view), byStatus, ...collect };
    });
  }

  private async shipmentsPerFlight(
    actor: Principal,
    flightIds: string[],
    tx: Transaction,
  ): Promise<Map<string, number>> {
    if (flightIds.length === 0) return new Map();
    const rows = await this.sequelize.query<{ flight_id: string; n: string }>(
      `SELECT l.flight_id, count(*) AS n
         FROM shipments s JOIN ticket_legs l ON l.id = s.ticket_leg_id
        WHERE s.tenant_id = :tenantId AND s.archived_at IS NULL AND l.flight_id IN (:flightIds)
              ${visibleShipmentsSql(actor, 's.id')}
        GROUP BY l.flight_id`,
      {
        replacements: { tenantId: actor.tenantId, flightIds },
        type: QueryTypes.SELECT,
        transaction: tx,
      },
    );
    return new Map(rows.map((r) => [r.flight_id, Number(r.n)]));
  }

  private async countByStatus(actor: Principal, tx: Transaction) {
    const rows = await this.sequelize.query<{ status: OpenStatus; n: string }>(
      `SELECT status, count(*) AS n FROM shipments
        WHERE tenant_id = :tenantId AND archived_at IS NULL AND status <> 'delivered'
              ${visibleShipmentsSql(actor, 'id')}
        GROUP BY status`,
      { replacements: { tenantId: actor.tenantId }, type: QueryTypes.SELECT, transaction: tx },
    );
    const counts = Object.fromEntries(OPEN_STATUSES.map((s) => [s, 0])) as Record<
      OpenStatus,
      number
    >;
    for (const r of rows) counts[r.status] = Number(r.n);
    return counts;
  }

  /** Counts the shipments to collect money for, and adds up what they still owe. */
  private async toCollect(actor: Principal, tx: Transaction) {
    const rows = await this.shipments.findAll({
      where: {
        [Op.and]: [
          { tenantId: actor.tenantId, archivedAt: null },
          // Nothing is asked for a draft yet, unless the customer already paid part of it.
          {
            [Op.or]: [
              { paymentStatus: 'partial' },
              { paymentStatus: 'unpaid', status: { [Op.ne]: 'drafted' } },
            ],
          },
          visibleShipments(actor),
        ],
      },
      transaction: tx,
    });
    const balances = await this.quotes.balances(rows, tx);
    const owedOn = (status: PaymentStatus): Owed => {
      const amounts = new Map<string, number>();
      let unpriced = 0;
      for (const { id } of rows.filter((r) => r.paymentStatus === status)) {
        const { currency, balance } = balances.get(id)!;
        if (balance === null) unpriced++;
        else if (balance > 0) amounts.set(currency, (amounts.get(currency) ?? 0) + balance);
      }
      return {
        amounts: [...amounts]
          .map(([currency, amount]) => ({ currency, amount }))
          .sort((a, b) => a.currency.localeCompare(b.currency)),
        unpriced,
      };
    };
    const count = (status: PaymentStatus) => rows.filter((r) => r.paymentStatus === status).length;
    return {
      payments: { unpaid: count('unpaid'), partial: count('partial') },
      owed: { unpaid: owedOn('unpaid'), partial: owedOn('partial') },
    };
  }
}
