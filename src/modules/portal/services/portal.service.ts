import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction, type WhereOptions } from 'sequelize';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import { paginate, type Paginated } from '../../../common/pagination/index.js';
import { QuoteService } from '../../../common/pricing/quote.service.js';
import type { QuoteView } from '../../../common/pricing/quote.types.js';
import { sumKg } from '../../../common/travel/capacity.js';
import { toFlightSummary, type FlightSummary } from '../../../common/travel/flight-summary.js';
import {
  Airline,
  Category,
  Flight,
  Product,
  Shipment,
  ShipmentGoods,
  ShipmentItem,
  ShipmentStatusHistory,
  TicketLeg,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { PortalFlightsQuery, PortalShipmentsQuery } from '../schemas/portal.schemas.js';
import type { PortalShipmentView } from '../types/portal.types.js';

/**
 * Everything a customer login can read. RLS only separates companies, so every query here must also
 * filter by the caller's own customer record.
 */
@Injectable()
export class PortalService {
  constructor(
    private readonly db: TenantDb,
    private readonly quotes: QuoteService,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    @InjectModel(ShipmentItem) private readonly items: typeof ShipmentItem,
    @InjectModel(ShipmentGoods) private readonly goods: typeof ShipmentGoods,
    @InjectModel(ShipmentStatusHistory) private readonly history: typeof ShipmentStatusHistory,
    @InjectModel(Flight) private readonly flights: typeof Flight,
    @InjectModel(TicketLeg) private readonly legs: typeof TicketLeg,
  ) {}

  listShipments(
    actor: Principal,
    query: PortalShipmentsQuery,
  ): Promise<Paginated<PortalShipmentView>> {
    return this.run(actor, async (tx) => {
      const page = await paginate(this.shipments, query, {
        where: this.own(actor),
        sortMap: { created: 'createdAt' },
        transaction: tx,
      });
      return { items: await this.toViews(page.items, tx), meta: page.meta };
    });
  }

  getShipment(actor: Principal, id: string): Promise<PortalShipmentView> {
    return this.run(actor, async (tx) => {
      const row = await this.shipments.findOne({
        where: { ...this.own(actor), id },
        transaction: tx,
      });
      if (!row) throw new ApiError(HttpStatus.NOT_FOUND, 'SHIPMENT_NOT_FOUND');
      const [view] = await this.toViews([row], tx);
      const history = await this.history.findAll({
        where: { shipmentId: id },
        order: [
          ['changedAt', 'ASC'],
          ['id', 'ASC'],
        ],
        transaction: tx,
      });
      return {
        ...view,
        history: history.map((h) => ({ status: h.toStatus, changedAt: h.changedAt })),
      };
    });
  }

  /** Only the customer's own shipment; category ids are of no use to them. */
  getPrice(actor: Principal, id: string): Promise<QuoteView> {
    return this.run(actor, async (tx) => {
      const row = await this.shipments.findOne({
        where: { ...this.own(actor), id },
        transaction: tx,
      });
      if (!row) throw new ApiError(HttpStatus.NOT_FOUND, 'SHIPMENT_NOT_FOUND');
      const quote = await this.quotes.quote(row, tx);
      return {
        ...quote,
        lines: quote.lines.map((l) => ({ ...l, categoryId: null, manual: false })),
      };
    });
  }

  /** All upcoming flights; past ones only if they carried this customer's goods. */
  listFlights(actor: Principal, query: PortalFlightsQuery): Promise<Paginated<FlightSummary>> {
    return this.run(actor, async (tx) => {
      const upcoming = query.when === 'upcoming';
      const where: WhereOptions[] = [
        { tenantId: actor.tenantId, archivedAt: null },
        { departsAt: { [upcoming ? Op.gte : Op.lt]: new Date() } },
      ];
      if (!upcoming) {
        const own = await this.shipments.findAll({
          where: this.own(actor),
          attributes: ['id'],
          include: [{ model: TicketLeg, attributes: ['flightId'], required: true }],
          transaction: tx,
        });
        where.push({ id: { [Op.in]: own.map((s) => s.leg.flightId) } });
      }
      const page = await paginate(this.flights, query, {
        where: { [Op.and]: where },
        include: [Airline],
        sortMap: { departs: 'departsAt' },
        fallbackOrder: [['departsAt', upcoming ? 'ASC' : 'DESC']],
        transaction: tx,
      });
      return { items: page.items.map(toFlightSummary), meta: page.meta };
    });
  }

  private run<T>(actor: Principal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, work);
  }

  /** The scope of every shipment query. A login without a customer link sees nothing. */
  private own(actor: Principal) {
    if (!actor.customerId) throw new ApiError(HttpStatus.NOT_FOUND, 'CUSTOMER_NOT_FOUND');
    return { tenantId: actor.tenantId, customerId: actor.customerId, archivedAt: null };
  }

  private async toViews(rows: Shipment[], tx: Transaction): Promise<PortalShipmentView[]> {
    if (rows.length === 0) return [];
    const items = await this.items.findAll({
      where: { shipmentId: rows.map((r) => r.id) },
      include: [Category],
      order: [['position', 'ASC']],
      transaction: tx,
    });
    const goods = await this.goods.findAll({
      where: { shipmentId: rows.map((r) => r.id) },
      // The cost is not theirs to see, so it is not even read.
      attributes: ['shipmentId', 'unit', 'quantity', 'weightKg'],
      include: [{ model: Product, attributes: ['name'] }],
      order: [['position', 'ASC']],
      transaction: tx,
    });
    const legs = await this.legs.findAll({
      where: { id: rows.map((r) => r.ticketLegId) },
      include: [{ model: Flight, include: [Airline] }],
      transaction: tx,
    });
    const flightOf = new Map(legs.map((l) => [l.id, toFlightSummary(l.flight)]));

    return rows.map((r) => {
      const own = items.filter((i) => i.shipmentId === r.id);
      const ownGoods = goods.filter((g) => g.shipmentId === r.id);
      return {
        id: r.id,
        number: r.number,
        status: r.status,
        paymentStatus: r.paymentStatus,
        flight: flightOf.get(r.ticketLegId)!,
        delivery: {
          countryCode: r.deliveryCountryCode,
          city: r.deliveryCity,
          line: r.deliveryLine,
          phone: r.deliveryPhone,
        },
        items: own.map((i) => ({
          categoryName: i.category.name,
          description: i.description,
          quantity: i.quantity,
          weightKg: Number(i.weightKg),
        })),
        goods: ownGoods.map((g) => ({
          productName: g.product.name,
          unit: g.unit,
          quantity: Number(g.quantity),
          weightKg: g.weightKg === null ? null : Number(g.weightKg),
        })),
        weightKg: sumKg([...own, ...ownGoods].map((i) => i.weightKg ?? 0)),
        createdAt: r.createdAt,
      };
    });
  }
}
