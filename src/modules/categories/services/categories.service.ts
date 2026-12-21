import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { AuditService } from '../../audit/audit.service.js';
import {
  ArchivableCrudService,
  type CrudConfig,
} from '../../../common/master-data/services/archivable-crud.service.js';
import { Category } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { CreateCategoryDto, UpdateCategoryDto } from '../schemas/categories.schemas.js';
import type { CategoryView } from '../types/categories.types.js';

const toView = (r: Category): CategoryView => ({
  id: r.id,
  name: r.name,
  archivedAt: r.archivedAt,
});

@Injectable()
export class CategoriesService extends ArchivableCrudService<
  Category,
  CategoryView,
  CreateCategoryDto,
  UpdateCategoryDto
> {
  protected readonly config: CrudConfig = {
    entity: 'category',
    notFound: 'CATEGORY_NOT_FOUND',
    searchColumns: ['name'],
    sortMap: { name: 'name', created: 'createdAt' },
  };

  constructor(db: TenantDb, audit: AuditService, @InjectModel(Category) model: typeof Category) {
    super(db, audit, model);
  }

  protected toViews(rows: Category[]): Promise<CategoryView[]> {
    return Promise.resolve(rows.map(toView));
  }
}
