import { Column, DataType, Model, PrimaryKey, Table } from 'sequelize-typescript';

export const CHAT_TARGETS = ['shipment', 'ticket'] as const;
export type ChatTarget = (typeof CHAT_TARGETS)[number];

/** RLS: tenant-scoped. Append-only. Belongs to exactly one shipment or ticket. */
@Table({ tableName: 'chat_messages', underscored: true, updatedAt: false })
export class ChatMessage extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @Column({ field: 'shipment_id', type: DataType.UUID })
  shipmentId: string | null;

  @Column({ field: 'ticket_id', type: DataType.UUID })
  ticketId: string | null;

  @Column({ field: 'author_id', type: DataType.UUID })
  authorId: string;

  @Column(DataType.TEXT)
  body: string;

  declare createdAt: Date;
}
