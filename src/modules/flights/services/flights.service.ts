import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import {
  ForeignKeyConstraintError,
  Op,
  literal,
  type Transaction,
  type WhereOptions,
} from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import {
  ArchivableCrudService,
  type ArchivableListQuery,
  type CrudConfig,
} from '../../../common/master-data/services/archivable-crud.service.js';
import { capacityOf, sumKg } from '../../../common/travel/capacity.js';
import { LegGuardService } from '../../../common/travel/leg-guard.service.js';
import { LegLoadService } from '../../../common/travel/leg-load.service.js';
import { formatLocalTime } from '../../../common/travel/local-time.js';
import {
  Airline,
  Flight,
  Shipment,
  Ticket,
  TicketLeg,
  TicketLegBaggage,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type {
  CreateFlightDto,
  ListFlightsQuery,
  UpdateFlightDto,
} from '../schemas/flights.schemas.js';
import type { FlightView } from '../types/flights.types.js';

const HOURS_12 = 12 * 3_600_000;

@Injectable()
export class FlightsService extends ArchivableCrudService<
  Flight,
  FlightView,
  CreateFlightDto,
  UpdateFlightDto
> {
  protected readonly config: CrudConfig = {
    entity: 'flight',
    notFound: 'FLIGHT_NOT_FOUND',
    conflict: 'FLIGHT_EXISTS',
    searchColumns: [
      'flightNumber',
      'originCity',
      'destinationCity',
      'originAirport',
      'destinationAirport',
    ],
    sortMap: { departs: 'departsAt', number: 'flightNumber', created: 'createdAt' },
    fallbackOrder: [['departsAt', 'DESC']],
  };

  constructor(
    db: TenantDb,
    audit: AuditService,
    @InjectModel(Flight) model: typeof Flight,
    @InjectModel(Airline) private readonly airlines: typeof Airline,
    @InjectModel(TicketLeg) private readonly legs: typeof TicketLeg,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    private readonly legLoad: LegLoadService,
    private readonly legGuard: LegGuardService,
  ) {
    super(db, audit, model);
  }

  create(actor: Principal, dto: CreateFlightDto, meta: ClientMeta): Promise<FlightView> {
    return this.mapCountryError(() => super.create(actor, dto, meta));
  }

  update(
    actor: Principal,
    id: string,
    dto: UpdateFlightDto,
    meta: ClientMeta,
  ): Promise<FlightView> {
    return this.mapCountryError(() => super.update(actor, id, dto, meta));
  }

  protected async beforeArchive(
    _actor: Principal,
    row: Flight,
    archived: boolean,
    tx: Transaction,
  ): Promise<void> {
    if (!archived) return;
    const legs = await this.legs.findAll({ where: { flightId: row.id }, transaction: tx });
    const legIds = legs.map((l) => l.id);
    const carried = await this.shipments.count({
      where: { ticketLegId: legIds, archivedAt: null },
      transaction: tx,
    });
    if (carried) throw new ApiError(HttpStatus.CONFLICT, 'FLIGHT_HAS_SHIPMENTS');
    if (await this.legGuard.carriesStock(legIds, tx))
      throw new ApiError(HttpStatus.CONFLICT, 'FLIGHT_HAS_STOCK');
  }

  /**
   * Live flights for the dashboard, inside the caller's transaction: from `day` on (soonest first), or
   * before it (latest first). `day` is midnight of an airport wall-clock date. At most `limit` for
   * each pair of countries, so a busy direction cannot push the other one out.
   */
  async fromDay(
    tx: Transaction,
    day: Date,
    side: 'from' | 'before',
    limit: number,
  ): Promise<FlightView[]> {
    const [compare, order] = side === 'from' ? ['>=', 'ASC'] : ['<', 'DESC'];
    // Row-level security keeps it to the caller's company.
    const nearest = `(SELECT id FROM (
        SELECT id, row_number() OVER (
                 PARTITION BY origin_country, destination_country
                 ORDER BY departs_at_local ${order}, id) AS place
          FROM flights
         WHERE archived_at IS NULL
           AND departs_at_local ${compare} ${this.model.sequelize!.escape(day.toISOString())}
      ) ranked WHERE place <= ${Number(limit)})`;
    const rows = await this.model.findAll({
      where: { id: { [Op.in]: literal(nearest) } },
      order: [
        ['departsAt', order],
        ['id', 'ASC'],
      ],
      transaction: tx,
    });
    return this.toViews(rows, tx);
  }

  protected listFilters(query: ArchivableListQuery): Promise<WhereOptions[]> {
    const { when, airlineId } = query as ListFlightsQuery;
    const filters: WhereOptions[] = [];
    // Times are local to the airport, so "now" is only accurate to a few hours.
    if (when === 'upcoming') filters.push({ departsAt: { [Op.gte]: new Date() } });
    if (when === 'past') filters.push({ departsAt: { [Op.lt]: new Date() } });
    if (airlineId) filters.push({ airlineId });
    return Promise.resolve(filters);
  }

  protected async beforeSave(
    actor: Principal,
    row: Flight | null,
    dto: CreateFlightDto | UpdateFlightDto,
    tx: Transaction,
  ): Promise<void> {
    const departs = dto.departsAt ?? row!.departsAt;
    const arrives = dto.arrivesAt ?? row!.arrivesAt;
    if (arrives.getTime() <= departs.getTime() - HOURS_12)
      throw new ApiError(HttpStatus.BAD_REQUEST, 'INVALID_FLIGHT_TIMES');

    // An archived airline stays on its old flights but cannot be picked again.
    if (dto.airlineId && dto.airlineId !== row?.airlineId) {
      const airline = await this.airlines.findOne({
        where: { id: dto.airlineId, tenantId: actor.tenantId, archivedAt: null },
        transaction: tx,
      });
      if (!airline) throw new ApiError(HttpStatus.NOT_FOUND, 'AIRLINE_NOT_FOUND');
    }
  }

  protected async toViews(rows: Flight[], tx: Transaction): Promise<FlightView[]> {
    if (rows.length === 0) return [];
    const [airlines, legs] = await Promise.all([
      this.airlines.findAll({
        where: { id: { [Op.in]: rows.map((r) => r.airlineId) } },
        transaction: tx,
      }),
      this.legs.findAll({
        where: { flightId: { [Op.in]: rows.map((r) => r.id) } },
        include: [TicketLegBaggage],
        transaction: tx,
      }),
    ]);
    const liveTickets = await Ticket.findAll({
      where: { id: { [Op.in]: legs.map((l) => l.ticketId) }, archivedAt: null },
      attributes: ['id'],
      transaction: tx,
    });
    const live = new Set(liveTickets.map((t) => t.id));
    const loadOf = await this.legLoad.byLeg(
      legs.map((l) => l.id),
      tx,
    );
    const airlineById = new Map(airlines.map((a) => [a.id, a]));

    return rows.map((r) => {
      const own = legs.filter((l) => l.flightId === r.id && live.has(l.ticketId));
      const airline = airlineById.get(r.airlineId)!;
      return {
        id: r.id,
        airline: { id: airline.id, name: airline.name, iataCode: airline.iataCode },
        flightNumber: r.flightNumber,
        originCountry: r.originCountry,
        originCity: r.originCity,
        originAirport: r.originAirport,
        destinationCountry: r.destinationCountry,
        destinationCity: r.destinationCity,
        destinationAirport: r.destinationAirport,
        departsAt: formatLocalTime(r.departsAt),
        arrivesAt: formatLocalTime(r.arrivesAt),
        notes: r.notes,
        travelers: own.length,
        loadKg: sumKg(own.map((l) => loadOf.get(l.id) ?? 0)),
        ...capacityOf(own.flatMap((l) => l.baggage)),
        archivedAt: r.archivedAt,
      };
    });
  }

  private async mapCountryError<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof ForeignKeyConstraintError)
        throw new ApiError(HttpStatus.BAD_REQUEST, 'UNKNOWN_COUNTRY');
      throw err;
    }
  }
}
