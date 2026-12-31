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
import { StockLot } from './stock-lot.model.js';

/** RLS: tenant-scoped. What an order takes from one lot. The price is of one piece or kg. */
@Table({ tableName: 'order_lines', underscored: true, timestamps: false })
export class OrderLine extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @Column({ field: 'order_id', type: DataType.UUID })
  orderId: string;

  @ForeignKey(() => StockLot)
  @Column({ field: 'stock_lot_id', type: DataType.UUID })
  stockLotId: string;

  @BelongsTo(() => StockLot)
  lot: Relation<StockLot>;

  /** As ordered; returns are apart. pg returns numeric as a string. */
  @Column(DataType.DECIMAL(9, 3))
  quantity: string | number;

  @Column({ field: 'price_amount', type: DataType.BIGINT })
  priceAmount: string | number;

  @Column(DataType.INTEGER)
  position: number;
}
