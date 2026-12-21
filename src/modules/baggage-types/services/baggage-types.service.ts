import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { AuditService } from '../../audit/audit.service.js';
import {
  ArchivableCrudService,
  type CrudConfig,
} from '../../../common/master-data/services/archivable-crud.service.js';
import { BaggageType } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type {
  CreateBaggageTypeDto,
  UpdateBaggageTypeDto,
} from '../schemas/baggage-types.schemas.js';
import type { BaggageTypeView } from '../types/baggage-types.types.js';

const toView = (r: BaggageType): BaggageTypeView => ({
  id: r.id,
  name: r.name,
  defaultMaxWeightKg: r.defaultMaxWeightKg === null ? null : Number(r.defaultMaxWeightKg),
  defaultEmptyWeightKg: r.defaultEmptyWeightKg === null ? null : Number(r.defaultEmptyWeightKg),
  archivedAt: r.archivedAt,
});

@Injectable()
export class BaggageTypesService extends ArchivableCrudService<
  BaggageType,
  BaggageTypeView,
  CreateBaggageTypeDto,
  UpdateBaggageTypeDto
> {
  protected readonly config: CrudConfig = {
    entity: 'baggage_type',
    notFound: 'BAGGAGE_TYPE_NOT_FOUND',
    searchColumns: ['name'],
    sortMap: { name: 'name', created: 'createdAt' },
  };

  constructor(
    db: TenantDb,
    audit: AuditService,
    @InjectModel(BaggageType) model: typeof BaggageType,
  ) {
    super(db, audit, model);
  }

  protected toViews(rows: BaggageType[]): Promise<BaggageTypeView[]> {
    return Promise.resolve(rows.map(toView));
  }
}
