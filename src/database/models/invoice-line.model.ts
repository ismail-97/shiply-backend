import { Column, DataType, Model, PrimaryKey, Table } from 'sequelize-typescript';
import type { PriceUnit } from './money.js';

/** RLS: tenant-scoped. A copy: it holds names and numbers, not references that can change. */
@Table({ tableName: 'invoice_lines', underscored: true, timestamps: false })
export class InvoiceLine extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @Column({ field: 'invoice_id', type: DataType.UUID })
  invoiceId: string;

  @Column(DataType.TEXT)
  kind: 'item' | 'goods' | 'adjustment';

  @Column(DataType.TEXT)
  label: string;

  @Column(DataType.TEXT)
  description: string | null;

  @Column(DataType.TEXT)
  unit: PriceUnit | null;

  /** pg returns numeric as a string. */
  @Column(DataType.DECIMAL(9, 3))
  quantity: string | number | null;

  @Column({ field: 'weight_kg', type: DataType.DECIMAL(8, 2) })
  weightKg: string | number | null;

  @Column({ field: 'unit_amount', type: DataType.BIGINT })
  unitAmount: string | number | null;

  @Column(DataType.BIGINT)
  amount: string | number;

  @Column(DataType.INTEGER)
  position: number;
}
