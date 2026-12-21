import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction, type WhereOptions } from 'sequelize';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import { paginate, searchWhere, type Paginated } from '../../../common/pagination/index.js';
import { capacityOf } from '../../../common/travel/capacity.js';
import { toFlightSummary } from '../../../common/travel/flight-summary.js';
import { LegLoadService } from '../../../common/travel/leg-load.service.js';
import {
  Airline,
  Flight,
  Ticket,
  TicketLeg,
  TicketLegBaggage,
  Traveler,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { LegOptionsQuery } from '../schemas/shipments.schemas.js';
import type { LegView } from '../types/shipments.types.js';

const SEARCH = [
  '$flight.flight_number$',
  '$flight.origin_city$',
  '$flight.destination_city$',
  '$ticket.traveler.name$',
];

/** The ticket legs a shipment can ride: what they are and how full they are. */
@Injectable()
export class ShipmentLegsService {
  constructor(
    private readonly db: TenantDb,
    private readonly legLoad: LegLoadService,
    @InjectModel(TicketLeg) private readonly legs: typeof TicketLeg,
    @InjectModel(Ticket) private readonly tickets: typeof Ticket,
    @InjectModel(Flight) private readonly flights: typeof Flight,
  ) {}

  options(actor: Principal, query: LegOptionsQuery): Promise<Paginated<LegView>> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, async (tx) => {
      const upcoming = query.when === 'upcoming';
      const filters: WhereOptions[] = [{ tenantId: actor.tenantId }];
      const search = searchWhere(SEARCH, query.q);
      if (search) filters.push(search);

      const page = await paginate(this.legs, query, {
        where: { [Op.and]: filters },
        include: [
          {
            model: Flight,
            required: true,
            where: { archivedAt: null, ...(upcoming && { departsAt: { [Op.gte]: new Date() } }) },
          },
          {
            model: Ticket,
            required: true,
            where: { archivedAt: null },
            include: [{ model: Traveler, required: true }],
          },
        ],
        fallbackOrder: [[{ model: Flight, as: 'flight' }, 'departsAt', upcoming ? 'ASC' : 'DESC']],
        transaction: tx,
      });
      const views = await this.views(
        page.items.map((l) => l.id),
        tx,
      );
      return { items: page.items.map((l) => views.get(l.id)!), meta: page.meta };
    });
  }

  /** Views for legs already referenced, archived or not. */
  async views(legIds: string[], tx: Transaction): Promise<Map<string, LegView>> {
    if (legIds.length === 0) return new Map();
    const rows = await this.legs.findAll({
      where: { id: legIds },
      include: [
        { model: Flight, include: [Airline] },
        { model: Ticket, include: [Traveler] },
        { model: TicketLegBaggage },
      ],
      transaction: tx,
    });
    const loads = await this.legLoad.byLeg(legIds, tx);
    return new Map(
      rows.map((l) => [
        l.id,
        {
          id: l.id,
          travelerName: l.ticket.traveler.name,
          flight: toFlightSummary(l.flight),
          capacityKg: capacityOf(l.baggage).capacityKg,
          loadKg: loads.get(l.id) ?? 0,
        },
      ]),
    );
  }

  /**
   * Checks a leg may take a new shipment. The share locks make this wait for, and block, a concurrent
   * archive of its ticket or flight.
   */
  async assertOpen(tenantId: string, legId: string, tx: Transaction): Promise<void> {
    const notFound = new ApiError(HttpStatus.NOT_FOUND, 'LEG_NOT_FOUND');
    const leg = await this.legs.findOne({ where: { id: legId, tenantId }, transaction: tx });
    if (!leg) throw notFound;
    const lock = { transaction: tx, lock: tx.LOCK.SHARE };
    const ticket = await this.tickets.findOne({ where: { id: leg.ticketId }, ...lock });
    const flight = await this.flights.findOne({ where: { id: leg.flightId }, ...lock });
    if (!ticket || ticket.archivedAt || !flight || flight.archivedAt) throw notFound;
  }
}
