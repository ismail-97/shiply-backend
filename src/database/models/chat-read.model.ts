import { Column, DataType, Model, PrimaryKey, Table } from 'sequelize-typescript';

/** RLS: tenant-scoped. How far each person has read each chat. */
@Table({ tableName: 'chat_reads', underscored: true, timestamps: false })
export class ChatRead extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @Column({ field: 'shipment_id', type: DataType.UUID })
  shipmentId: string | null;

  @Column({ field: 'ticket_id', type: DataType.UUID })
  ticketId: string | null;

  @Column({ field: 'user_id', type: DataType.UUID })
  userId: string;

  @Column({ field: 'last_read_at', type: DataType.DATE })
  lastReadAt: Date;
}
