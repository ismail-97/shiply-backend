import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import {
  ArchivableCrudService,
  type ArchivableListQuery,
  type CrudConfig,
} from '../../../common/master-data/services/archivable-crud.service.js';
import type { Paginated } from '../../../common/pagination/index.js';
import { roleAllows } from '../../../common/permissions/utils/role-allows.js';
import { Product } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { CreateProductDto, UpdateProductDto } from '../schemas/products.schemas.js';
import type { AmountView, ProductView } from '../types/products.types.js';

/** A row that was just created has undefined where the database has null. */
const amountView = (amount: string | number | null, currency: string | null): AmountView | null =>
  amount == null || currency == null ? null : { amount: Number(amount), currency };

const toView = (r: Product): ProductView => ({
  id: r.id,
  name: r.name,
  unit: r.unit,
  cost: amountView(r.costAmount, r.costCurrency),
  price: amountView(r.priceAmount, r.priceCurrency),
  weightKg: r.weightKg == null ? null : Number(r.weightKg),
  archivedAt: r.archivedAt ?? null,
});

/** The goods a company buys and resells. What is in stock is in `stock_lots`. */
@Injectable()
export class ProductsService extends ArchivableCrudService<
  Product,
  ProductView,
  CreateProductDto,
  UpdateProductDto
> {
  protected readonly config: CrudConfig = {
    entity: 'product',
    notFound: 'PRODUCT_NOT_FOUND',
    searchColumns: ['name'],
    sortMap: { name: 'name', created: 'createdAt' },
  };

  constructor(db: TenantDb, audit: AuditService, @InjectModel(Product) model: typeof Product) {
    super(db, audit, model);
  }

  /** The only read open to roles that may not see costs. */
  override async list(
    actor: Principal,
    query: ArchivableListQuery,
  ): Promise<Paginated<ProductView>> {
    const page = await super.list(actor, query);
    if (roleAllows(actor.role, 'viewMoney')) return page;
    return { ...page, items: page.items.map(({ cost: _cost, ...rest }) => rest) };
  }

  protected attributes(
    _actor: Principal,
    row: Product | null,
    { cost, price, unit }: UpdateProductDto,
  ): Promise<Record<string, unknown>> {
    return Promise.resolve({
      // A kg weighs a kg.
      ...((unit ?? row?.unit) === 'kg' && { weightKg: null }),
      ...(cost !== undefined && {
        costAmount: cost?.amount ?? null,
        costCurrency: cost?.currency ?? null,
      }),
      ...(price !== undefined && {
        priceAmount: price?.amount ?? null,
        priceCurrency: price?.currency ?? null,
      }),
    });
  }

  protected toViews(rows: Product[]): Promise<ProductView[]> {
    return Promise.resolve(rows.map(toView));
  }
}
