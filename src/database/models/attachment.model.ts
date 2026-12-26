import { Column, DataType, Model, PrimaryKey, Table } from 'sequelize-typescript';

export const ATTACHMENT_TARGETS = ['shipment', 'ticket', 'traveler', 'payment'] as const;
export type AttachmentTarget = (typeof ATTACHMENT_TARGETS)[number];

/** RLS: tenant-scoped. Archived, never deleted. */
@Table({ tableName: 'attachments', underscored: true })
export class Attachment extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @Column({ field: 'target_type', type: DataType.TEXT })
  targetType: AttachmentTarget;

  @Column({ field: 'shipment_id', type: DataType.UUID })
  shipmentId: string | null;

  @Column({ field: 'ticket_id', type: DataType.UUID })
  ticketId: string | null;

  @Column({ field: 'traveler_id', type: DataType.UUID })
  travelerId: string | null;

  @Column({ field: 'payment_id', type: DataType.UUID })
  paymentId: string | null;

  @Column({ field: 'file_name', type: DataType.TEXT })
  fileName: string;

  @Column({ field: 'content_type', type: DataType.TEXT })
  contentType: string;

  @Column(DataType.INTEGER)
  size: number;

  @Column({ field: 'storage_key', type: DataType.TEXT })
  storageKey: string;

  @Column(DataType.BOOLEAN)
  shared: boolean;

  /** The sender in the chat a file was imported from. */
  @Column({ field: 'sent_by', type: DataType.TEXT })
  sentBy: string | null;

  @Column({ field: 'sent_at', type: DataType.DATE })
  sentAt: Date | null;

  /** How many pieces the picture shows, when someone counted them. */
  @Column(DataType.INTEGER)
  pieces: number | null;

  @Column({ field: 'uploaded_at', type: DataType.DATE })
  uploadedAt: Date | null;

  @Column({ field: 'created_by', type: DataType.UUID })
  createdBy: string;

  @Column({ field: 'archived_at', type: DataType.DATE })
  archivedAt: Date | null;

  declare createdAt: Date;
}
