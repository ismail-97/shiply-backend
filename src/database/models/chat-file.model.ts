import { Column, DataType, Model, PrimaryKey, Table } from 'sequelize-typescript';

/** RLS: tenant-scoped. A file sent in a shipment's or a ticket's chat. */
@Table({ tableName: 'chat_files', underscored: true, updatedAt: false })
export class ChatFile extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @Column({ field: 'shipment_id', type: DataType.UUID })
  shipmentId: string | null;

  @Column({ field: 'ticket_id', type: DataType.UUID })
  ticketId: string | null;

  /** Null until the message carrying it is sent. */
  @Column({ field: 'message_id', type: DataType.UUID })
  messageId: string | null;

  @Column({ field: 'file_name', type: DataType.TEXT })
  fileName: string;

  @Column({ field: 'content_type', type: DataType.TEXT })
  contentType: string;

  @Column(DataType.INTEGER)
  size: number;

  @Column({ field: 'storage_key', type: DataType.TEXT })
  storageKey: string;

  @Column({ field: 'created_by', type: DataType.UUID })
  createdBy: string;

  declare createdAt: Date;
}
