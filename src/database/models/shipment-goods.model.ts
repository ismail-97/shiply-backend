import {
  BelongsTo,
  Column,
  DataType,
  ForeignKey,
  Model,
  PrimaryKey,
  Table,
} from 'sequelize-typescript';
import type { ConfirmedRate, PriceUnit } from './money.js';
import { Product } from './product.model.js';
import type { Relation } from './relation.js';

/**
 * RLS: tenant-scoped. Cost and price are of one piece or kg; weight and `costBaseAmount` are of the whole
 * line. The cost is for owner and admin only.
 */
@Table({ tableName: 'shipment_goods', underscored: true, timestamps: false })
export class ShipmentGoods extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @Column({ field: 'shipment_id', type: DataType.UUID })
  shipmentId: string;

  @ForeignKey(() => Product)
  @Column({ field: 'product_id', type: DataType.UUID })
  productId: string;

  @BelongsTo(() => Product)
  product: Relation<Product>;

  @Column({ type: DataType.TEXT, defaultValue: 'unit' })
  unit: PriceUnit;

  /** Whole for pieces. pg returns numeric as a string. */
  @Column(DataType.DECIMAL(9, 3))
  quantity: string | number;

  @Column({ field: 'weight_kg', type: DataType.DECIMAL(8, 2) })
  weightKg: string | number | null;

  @Column({ field: 'price_amount', type: DataType.BIGINT })
  priceAmount: string | number;

  @Column({ field: 'cost_amount', type: DataType.BIGINT })
  costAmount: string | number | null;

  @Column({ field: 'cost_currency', type: DataType.CHAR(3) })
  costCurrency: string | null;

  @Column({ field: 'cost_rate', type: DataType.JSONB })
  costRate: ConfirmedRate | null;

  @Column({ field: 'cost_base_amount', type: DataType.BIGINT })
  costBaseAmount: string | number | null;

  @Column({ field: 'cost_base_currency', type: DataType.CHAR(3) })
  costBaseCurrency: string | null;

  @Column(DataType.INTEGER)
  position: number;
}
