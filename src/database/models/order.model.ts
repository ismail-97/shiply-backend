import {
  BelongsTo,
  Column,
  DataType,
  ForeignKey,
  Model,
  PrimaryKey,
  Table,
} from 'sequelize-typescript';
import { Customer } from './customer.model.js';
import type { Relation } from './relation.js';

export const ORDER_STATUSES = ['unpaid', 'partial', 'paid', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** RLS: tenant-scoped. Stock sold to a customer. */
@Table({ tableName: 'orders', underscored: true })
export class Order extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @Column(DataType.INTEGER)
  number: number;

  @ForeignKey(() => Customer)
  @Column({ field: 'customer_id', type: DataType.UUID })
  customerId: string;

  @BelongsTo(() => Customer)
  customer: Relation<Customer>;

  @Column(DataType.CHAR(3))
  currency: string;

  /** Derived; only the order ledger writes it. */
  @Column({ type: DataType.TEXT, defaultValue: 'unpaid' })
  status: OrderStatus;

  @Column(DataType.TEXT)
  note: string | null;

  @Column({ field: 'created_by', type: DataType.UUID })
  createdBy: string;

  declare createdAt: Date;
}
