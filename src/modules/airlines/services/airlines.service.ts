import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { AuditService } from '../../audit/audit.service.js';
import {
  ArchivableCrudService,
  type CrudConfig,
} from '../../../common/master-data/services/archivable-crud.service.js';
import { Airline } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { CreateAirlineDto, UpdateAirlineDto } from '../schemas/airlines.schemas.js';
import type { AirlineView } from '../types/airlines.types.js';

const toView = (r: Airline): AirlineView => ({
  id: r.id,
  name: r.name,
  iataCode: r.iataCode,
  archivedAt: r.archivedAt,
});

@Injectable()
export class AirlinesService extends ArchivableCrudService<
  Airline,
  AirlineView,
  CreateAirlineDto,
  UpdateAirlineDto
> {
  protected readonly config: CrudConfig = {
    entity: 'airline',
    notFound: 'AIRLINE_NOT_FOUND',
    searchColumns: ['name', 'iata_code'],
    sortMap: { name: 'name', iata: 'iataCode', created: 'createdAt' },
  };

  constructor(db: TenantDb, audit: AuditService, @InjectModel(Airline) model: typeof Airline) {
    super(db, audit, model);
  }

  protected toViews(rows: Airline[]): Promise<AirlineView[]> {
    return Promise.resolve(rows.map(toView));
  }
}
