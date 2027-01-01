import {
  BelongsTo,
  Column,
  DataType,
  ForeignKey,
  HasMany,
  Model,
  PrimaryKey,
  Table,
} from 'sequelize-typescript';
import type { Relation } from './relation.js';
import { Customer } from './customer.model.js';
import type { ManualPricing } from './money.js';
import { ShipmentItem } from './shipment-item.model.js';
import type { PaymentStatus, ShipmentStatus } from './shipment-status.js';
import { TicketLeg } from './ticket-leg.model.js';

/** RLS: tenant-scoped. Delivery columns are a copy of the customer's address at the time. */
@Table({ tableName: 'shipments', underscored: true })
export class Shipment extends Model {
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

  @ForeignKey(() => TicketLeg)
  @Column({ field: 'ticket_leg_id', type: DataType.UUID })
  ticketLegId: string;

  @BelongsTo(() => TicketLeg)
  leg: Relation<TicketLeg>;

  @Column({ type: DataType.TEXT, defaultValue: 'drafted' })
  status: ShipmentStatus;

  @Column({ field: 'payment_status', type: DataType.TEXT, defaultValue: 'unpaid' })
  paymentStatus: PaymentStatus;

  @Column({ field: 'delivery_country_code', type: DataType.CHAR(2) })
  deliveryCountryCode: string | null;

  @Column({ field: 'delivery_city', type: DataType.TEXT })
  deliveryCity: string | null;

  @Column({ field: 'delivery_line', type: DataType.TEXT })
  deliveryLine: string | null;

  @Column({ field: 'delivery_notes', type: DataType.TEXT })
  deliveryNotes: string | null;

  @Column({ field: 'delivery_phone', type: DataType.TEXT })
  deliveryPhone: string | null;

  @Column(DataType.TEXT)
  notes: string | null;

  /** Null when unknown: text from before this was kept. */
  @Column({ field: 'notes_by', type: DataType.UUID })
  notesBy: string | null;

  @Column({ field: 'manual_pricing', type: DataType.JSONB })
  manualPricing: ManualPricing | null;

  /** What the goods are sold in, and with them the whole shipment. Null without goods. */
  @Column({ field: 'goods_currency', type: DataType.CHAR(3) })
  goodsCurrency: string | null;

  @Column({ field: 'created_by', type: DataType.UUID })
  createdBy: string;

  @HasMany(() => ShipmentItem)
  items: ShipmentItem[];

  @Column({ field: 'archived_at', type: DataType.DATE })
  archivedAt: Date | null;

  declare createdAt: Date;
}
