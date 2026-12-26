import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { ForeignKeyConstraintError, Op, type Transaction } from 'sequelize';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import {
  ArchivableCrudService,
  type CrudConfig,
} from '../../../common/master-data/services/archivable-crud.service.js';
import { Airline, FlightTemplate } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import type {
  CreateFlightTemplateDto,
  UpdateFlightTemplateDto,
} from '../schemas/flight-templates.schemas.js';
import type { FlightTemplateView } from '../types/flight-templates.types.js';

@Injectable()
export class FlightTemplatesService extends ArchivableCrudService<
  FlightTemplate,
  FlightTemplateView,
  CreateFlightTemplateDto,
  UpdateFlightTemplateDto
> {
  protected readonly config: CrudConfig = {
    entity: 'flight_template',
    notFound: 'FLIGHT_TEMPLATE_NOT_FOUND',
    conflict: 'FLIGHT_TEMPLATE_EXISTS',
    searchColumns: ['flightNumber', 'originCity', 'destinationCity'],
    sortMap: { number: 'flightNumber', created: 'createdAt' },
    fallbackOrder: [['flightNumber', 'ASC']],
  };

  constructor(
    db: TenantDb,
    audit: AuditService,
    @InjectModel(FlightTemplate) model: typeof FlightTemplate,
    @InjectModel(Airline) private readonly airlines: typeof Airline,
  ) {
    super(db, audit, model);
  }

  create(
    actor: Principal,
    dto: CreateFlightTemplateDto,
    meta: ClientMeta,
  ): Promise<FlightTemplateView> {
    return this.mapCountryError(() => super.create(actor, dto, meta));
  }

  update(
    actor: Principal,
    id: string,
    dto: UpdateFlightTemplateDto,
    meta: ClientMeta,
  ): Promise<FlightTemplateView> {
    return this.mapCountryError(() => super.update(actor, id, dto, meta));
  }

  protected async beforeSave(
    actor: Principal,
    row: FlightTemplate | null,
    dto: CreateFlightTemplateDto | UpdateFlightTemplateDto,
    tx: Transaction,
  ): Promise<void> {
    // An archived airline stays on its old rows but cannot be picked again.
    if (dto.airlineId && dto.airlineId !== row?.airlineId) {
      const airline = await this.airlines.findOne({
        where: { id: dto.airlineId, tenantId: actor.tenantId, archivedAt: null },
        transaction: tx,
      });
      if (!airline) throw new ApiError(HttpStatus.NOT_FOUND, 'AIRLINE_NOT_FOUND');
    }
  }

  /** A number taken by an archived row is free again, so coming back is checked by the index. */
  protected async toViews(rows: FlightTemplate[], tx: Transaction): Promise<FlightTemplateView[]> {
    if (rows.length === 0) return [];
    const airlines = await this.airlines.findAll({
      where: { id: { [Op.in]: rows.map((r) => r.airlineId) } },
      transaction: tx,
    });
    const byId = new Map(airlines.map((a) => [a.id, a]));
    return rows.map((r) => {
      const airline = byId.get(r.airlineId)!;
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
        departsTime: r.departsTime,
        arrivesTime: r.arrivesTime,
        arrivalDayOffset: r.arrivalDayOffset,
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
