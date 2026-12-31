import {
  BelongsTo,
  Column,
  DataType,
  ForeignKey,
  Model,
  PrimaryKey,
  Table,
} from 'sequelize-typescript';
import type { Relation } from './relation.js';
import { StockLoss } from './stock-loss.model.js';

/** RLS: tenant-scoped. Goods an order gave back. Archived when entered by mistake. */
@Table({ tableName: 'order_returns', underscored: true, updatedAt: false })
export class OrderReturn extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @Column({ field: 'order_line_id', type: DataType.UUID })
  orderLineId: string;

  /** pg returns numeric as a string. */
  @Column(DataType.DECIMAL(9, 3))
  quantity: string | number;

  /** Null when the goods went back to the stock. */
  @ForeignKey(() => StockLoss)
  @Column({ field: 'stock_loss_id', type: DataType.UUID })
  stockLossId: string | null;

  @BelongsTo(() => StockLoss)
  loss: Relation<StockLoss> | null;

  @Column(DataType.TEXT)
  note: string | null;

  @Column({ field: 'created_by', type: DataType.UUID })
  createdBy: string;

  @Column({ field: 'archived_at', type: DataType.DATE })
  archivedAt: Date | null;

  declare createdAt: Date;
}
