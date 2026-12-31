import { Column, DataType, Model, PrimaryKey, Table } from 'sequelize-typescript';
import type { PriceUnit } from './money.js';

/** RLS: tenant-scoped. Cost and price are of one `unit` (a piece or a kg), weight of one piece. They only fill in a new line. */
@Table({ tableName: 'products', underscored: true })
export class Product extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @Column(DataType.TEXT)
  name: string;

  /** What it is counted in. Lines keep their own copy. */
  @Column({ type: DataType.TEXT, defaultValue: 'unit' })
  unit: PriceUnit;

  @Column({ field: 'cost_amount', type: DataType.BIGINT })
  costAmount: string | number | null;

  @Column({ field: 'cost_currency', type: DataType.CHAR(3) })
  costCurrency: string | null;

  @Column({ field: 'price_amount', type: DataType.BIGINT })
  priceAmount: string | number | null;

  @Column({ field: 'price_currency', type: DataType.CHAR(3) })
  priceCurrency: string | null;

  /** pg returns numeric as a string. */
  @Column({ field: 'weight_kg', type: DataType.DECIMAL(8, 3) })
  weightKg: string | number | null;

  @Column({ field: 'archived_at', type: DataType.DATE })
  archivedAt: Date | null;
}
