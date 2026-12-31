import { Column, DataType, Model, PrimaryKey, Table } from 'sequelize-typescript';
import type { ConfirmedRate } from './money.js';

export type PaymentKind = 'payment' | 'refund';

/**
 * RLS: tenant-scoped. Voided, never deleted. Belongs to a shipment and its invoice, or to an order; only
 * an order has refunds. Amounts are positive either way.
 */
@Table({ tableName: 'payments', underscored: true, updatedAt: false })
export class Payment extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @Column({ field: 'shipment_id', type: DataType.UUID })
  shipmentId: string | null;

  @Column({ field: 'order_id', type: DataType.UUID })
  orderId: string | null;

  @Column({ type: DataType.TEXT, defaultValue: 'payment' })
  kind: PaymentKind;

  @Column({ field: 'invoice_id', type: DataType.UUID })
  invoiceId: string | null;

  @Column(DataType.BIGINT)
  amount: string | number;

  @Column(DataType.CHAR(3))
  currency: string;

  /** What it settles, in the currency of the invoice or order. */
  @Column({ field: 'invoice_amount', type: DataType.BIGINT })
  invoiceAmount: string | number;

  @Column({ field: 'base_amount', type: DataType.BIGINT })
  baseAmount: string | number;

  @Column({ field: 'base_currency', type: DataType.CHAR(3) })
  baseCurrency: string;

  @Column(DataType.JSONB)
  rates: ConfirmedRate[];

  @Column({ field: 'paid_on', type: DataType.DATEONLY })
  paidOn: string;

  @Column(DataType.TEXT)
  note: string | null;

  @Column({ field: 'created_by', type: DataType.UUID })
  createdBy: string;

  @Column({ field: 'voided_at', type: DataType.DATE })
  voidedAt: Date | null;

  @Column({ field: 'voided_by', type: DataType.UUID })
  voidedBy: string | null;

  @Column({ field: 'void_reason', type: DataType.TEXT })
  voidReason: string | null;

  declare createdAt: Date;
}
