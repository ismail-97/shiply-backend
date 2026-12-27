import { Column, DataType, Model, PrimaryKey, Table } from 'sequelize-typescript';

@Table({ tableName: 'users', underscored: true })
export class User extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column(DataType.CITEXT)
  email: string;

  @Column({ field: 'password_hash', type: DataType.TEXT })
  passwordHash: string;

  @Column({ field: 'full_name', type: DataType.TEXT })
  fullName: string;

  @Column(DataType.TEXT)
  locale: 'en' | 'ar' | 'tr';

  @Column(DataType.TEXT)
  status: 'active' | 'disabled';

  @Column({ field: 'email_verified_at', type: DataType.DATE })
  emailVerifiedAt: Date | null;

  @Column({ field: 'password_changed_at', type: DataType.DATE })
  passwordChangedAt: Date | null;

  /** Where their picture is stored; null without one. */
  @Column({ field: 'avatar_key', type: DataType.TEXT })
  avatarKey: string | null;
}
