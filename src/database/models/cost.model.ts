import { Column, DataType, Model, PrimaryKey, Table } from 'sequelize-typescript';
import type { ConfirmedRate } from './money.js';

/** RLS: tenant-scoped. On a ticket or on a shipment, never both. Archived, never deleted. */
@Table({ tableName: 'costs', underscored: true })
export class Cost extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @Column({ field: 'ticket_id', type: DataType.UUID })
  ticketId: string | null;

  @Column({ field: 'shipment_id', type: DataType.UUID })
  shipmentId: string | null;

  @Column(DataType.TEXT)
  label: string;

  @Column(DataType.BIGINT)
  amount: string | number;

  @Column(DataType.CHAR(3))
  currency: string;

  @Column({ field: 'base_amount', type: DataType.BIGINT })
  baseAmount: string | number;

  @Column({ field: 'base_currency', type: DataType.CHAR(3) })
  baseCurrency: string;

  @Column(DataType.JSONB)
  rate: ConfirmedRate | null;

  /** On a shipment: what the customer pays for it, in the currency of the shipment's price. */
  @Column({ field: 'charge_amount', type: DataType.BIGINT })
  chargeAmount: string | number | null;

  @Column({ field: 'charge_currency', type: DataType.CHAR(3) })
  chargeCurrency: string | null;

  @Column({ field: 'created_by', type: DataType.UUID })
  createdBy: string;

  @Column({ field: 'archived_at', type: DataType.DATE })
  archivedAt: Date | null;

  declare createdAt: Date;
}
