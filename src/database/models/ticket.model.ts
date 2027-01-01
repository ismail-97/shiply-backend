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
import type { ConfirmedRate } from './money.js';
import type { Relation } from './relation.js';
import { TicketLeg } from './ticket-leg.model.js';
import { Traveler } from './traveler.model.js';

/** RLS: tenant-scoped. Amounts are in minor units; money fields are hidden without `viewMoney`. */
@Table({ tableName: 'tickets', underscored: true })
export class Ticket extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @ForeignKey(() => Traveler)
  @Column({ field: 'traveler_id', type: DataType.UUID })
  travelerId: string;

  @BelongsTo(() => Traveler)
  traveler: Relation<Traveler>;

  @Column({ field: 'booking_ref', type: DataType.TEXT })
  bookingRef: string | null;

  /** pg returns bigint as a string. */
  @Column({ field: 'cost_amount', type: DataType.BIGINT })
  costAmount: string | number | null;

  @Column({ field: 'cost_currency', type: DataType.CHAR(3) })
  costCurrency: string | null;

  @Column({ field: 'paid_share_amount', type: DataType.BIGINT })
  paidShareAmount: string | number | null;

  @Column({ field: 'cost_base_amount', type: DataType.BIGINT })
  costBaseAmount: string | number | null;

  @Column({ field: 'paid_share_base_amount', type: DataType.BIGINT })
  paidShareBaseAmount: string | number | null;

  @Column({ field: 'cost_base_currency', type: DataType.CHAR(3) })
  costBaseCurrency: string | null;

  @Column({ field: 'cost_rate', type: DataType.JSONB })
  costRate: ConfirmedRate | null;

  @Column(DataType.TEXT)
  notes: string | null;

  /** Null when unknown: text from before this was kept. */
  @Column({ field: 'notes_by', type: DataType.UUID })
  notesBy: string | null;

  @HasMany(() => TicketLeg)
  legs: TicketLeg[];

  @Column({ field: 'archived_at', type: DataType.DATE })
  archivedAt: Date | null;
}
