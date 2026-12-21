import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction } from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import {
  ArchivableCrudService,
  type CrudConfig,
} from '../../../common/master-data/services/archivable-crud.service.js';
import {
  byDefaultThenCreated,
  replacePhones,
  toPhoneView,
} from '../../../common/master-data/utils/contacts.js';
import { Traveler, TravelerPhone } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { CreateTravelerDto, UpdateTravelerDto } from '../schemas/travelers.schemas.js';
import type { TravelerView } from '../types/travelers.types.js';

@Injectable()
export class TravelersService extends ArchivableCrudService<
  Traveler,
  TravelerView,
  CreateTravelerDto,
  UpdateTravelerDto
> {
  protected readonly config: CrudConfig = {
    entity: 'traveler',
    notFound: 'TRAVELER_NOT_FOUND',
    searchColumns: ['name', 'notes', 'id_note'],
    sortMap: { name: 'name', created: 'createdAt' },
  };

  constructor(
    db: TenantDb,
    audit: AuditService,
    @InjectModel(Traveler) model: typeof Traveler,
    @InjectModel(TravelerPhone) private readonly phones: typeof TravelerPhone,
  ) {
    super(db, audit, model);
  }

  protected async saveRelations(
    row: Traveler,
    dto: CreateTravelerDto | UpdateTravelerDto,
    tx: Transaction,
  ): Promise<void> {
    if (dto.phones)
      await replacePhones(this.phones, 'travelerId', row.id, row.tenantId, dto.phones, tx);
  }

  protected async toViews(rows: Traveler[], tx: Transaction): Promise<TravelerView[]> {
    if (rows.length === 0) return [];
    const phones = await this.phones.findAll({
      where: { travelerId: { [Op.in]: rows.map((r) => r.id) } },
      transaction: tx,
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      idNote: r.idNote,
      notes: r.notes,
      phones: phones
        .filter((p) => p.travelerId === r.id)
        .sort(byDefaultThenCreated)
        .map(toPhoneView),
      archivedAt: r.archivedAt,
    }));
  }
}
