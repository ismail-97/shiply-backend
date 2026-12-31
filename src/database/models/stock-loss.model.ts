import { Column, DataType, Model, PrimaryKey, Table } from 'sequelize-typescript';

export const LOSS_REASONS = ['expired', 'damaged', 'missing'] as const;
export type LossReason = (typeof LOSS_REASONS)[number];

/** RLS: tenant-scoped. Stock that will never be sold. Archived when entered by mistake. */
@Table({ tableName: 'stock_losses', underscored: true, updatedAt: false })
export class StockLoss extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @Column({ field: 'stock_lot_id', type: DataType.UUID })
  stockLotId: string;

  /** pg returns numeric as a string. */
  @Column(DataType.DECIMAL(9, 3))
  quantity: string | number;

  @Column(DataType.TEXT)
  reason: LossReason;

  @Column(DataType.TEXT)
  note: string | null;

  @Column({ field: 'created_by', type: DataType.UUID })
  createdBy: string;

  @Column({ field: 'archived_at', type: DataType.DATE })
  archivedAt: Date | null;

  declare createdAt: Date;
}
