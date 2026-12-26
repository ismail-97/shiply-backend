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

  /** The original sender of an imported message; null for one written here. */
  @Column({ field: 'author_name', type: DataType.TEXT })
  authorName: string | null;

  /** The imported sender was matched to a user, who is then the author. */
  @Column({ field: 'author_mapped', type: DataType.BOOLEAN, defaultValue: false })
  authorMapped: boolean;

  @Column(DataType.TEXT)
  body: string;

  /** The earlier message of the same chat this one answers. */
  @Column({ field: 'reply_to_id', type: DataType.UUID })
  replyToId: string | null;

  declare createdAt: Date;
}
