import {
  BelongsTo,
  Column,
  DataType,
  ForeignKey,
  Model,
  PrimaryKey,
  Table,
} from 'sequelize-typescript';
import type { Relation } from './relation.js';
import { User } from './user.model.js';

/** RLS: tenant-scoped. A team member working on a shipment. */
@Table({ tableName: 'shipment_assignees', underscored: true, updatedAt: false })
export class ShipmentAssignee extends Model {
  @PrimaryKey
  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @PrimaryKey
  @Column({ field: 'shipment_id', type: DataType.UUID })
  shipmentId: string;

  @PrimaryKey
  @ForeignKey(() => User)
  @Column({ field: 'user_id', type: DataType.UUID })
  userId: string;

  @BelongsTo(() => User)
  user: Relation<User>;
}
