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
import { TicketLeg } from './ticket-leg.model.js';

/**
 * RLS: tenant-scoped. Goods bought before anyone ordered them. Cost and price are of one piece or kg;
 * weight and `costBaseAmount` are of the whole lot.
 */
@Table({ tableName: 'stock_lots', underscored: true })
export class StockLot extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @ForeignKey(() => Product)
  @Column({ field: 'product_id', type: DataType.UUID })
  productId: string;

  @BelongsTo(() => Product)
  product: Relation<Product>;

  /** Null for stock that came without a ticket in the system. */
  @ForeignKey(() => TicketLeg)
  @Column({ field: 'ticket_leg_id', type: DataType.UUID })
  ticketLegId: string | null;

  @BelongsTo(() => TicketLeg)
  leg: Relation<TicketLeg> | null;

  @Column(DataType.TEXT)
  unit: PriceUnit;

  /** As bought. pg returns numeric as a string. */
  @Column(DataType.DECIMAL(9, 3))
  quantity: string | number;

  @Column({ field: 'weight_kg', type: DataType.DECIMAL(8, 2) })
  weightKg: string | number | null;

  @Column({ field: 'price_amount', type: DataType.BIGINT })
  priceAmount: string | number | null;

  @Column({ field: 'price_currency', type: DataType.CHAR(3) })
  priceCurrency: string | null;

  @Column({ field: 'cost_amount', type: DataType.BIGINT })
  costAmount: string | number;

  @Column({ field: 'cost_currency', type: DataType.CHAR(3) })
  costCurrency: string;

  @Column({ field: 'cost_rate', type: DataType.JSONB })
  costRate: ConfirmedRate | null;

  @Column({ field: 'cost_base_amount', type: DataType.BIGINT })
  costBaseAmount: string | number;

  @Column({ field: 'cost_base_currency', type: DataType.CHAR(3) })
  costBaseCurrency: string;

  /** Null while it is on the way. */
  @Column({ field: 'arrived_at', type: DataType.DATE })
  arrivedAt: Date | null;

  @Column({ field: 'created_by', type: DataType.UUID })
  createdBy: string;

  @Column({ field: 'archived_at', type: DataType.DATE })
  archivedAt: Date | null;

  declare createdAt: Date;
}
