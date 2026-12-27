import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { User } from '../../../database/models/index.js';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { StorageService } from '../../storage/storage.service.js';
import type { FinishAvatarDto, StartAvatarDto } from '../schemas/profile.schemas.js';
import type { ProfileView } from '../types/profile.types.js';

/** What a person changes about their own account. `users` is a global table, outside any company. */
@Injectable()
export class ProfileService {
  constructor(
    private readonly sequelize: Sequelize,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    @InjectModel(User) private readonly users: typeof User,
  ) {}

  async get(actor: Principal): Promise<ProfileView> {
    const user = await this.users.findByPk(actor.userId, {
      attributes: ['id', 'avatarKey'],
      rejectOnEmpty: true,
    });
    return this.view(user.avatarKey);
  }

  async startAvatar(
    actor: Principal,
    dto: StartAvatarDto,
  ): Promise<{ uploadId: string; uploadUrl: string }> {
    const uploadId = randomUUID();
    const key = this.key(actor, uploadId);
    return { uploadId, uploadUrl: await this.storage.uploadUrl(key, dto.contentType, dto.size) };
  }

  /** The new picture counts once storage has it; the one before is then deleted. */
  async finishAvatar(
    actor: Principal,
    dto: FinishAvatarDto,
    meta: ClientMeta,
  ): Promise<ProfileView> {
    const key = this.key(actor, dto.uploadId);
    if (!(await this.storage.sizeOf(key)))
      throw new ApiError(HttpStatus.CONFLICT, 'UPLOAD_INCOMPLETE');
    await this.replace(actor, key, 'profile.avatar_changed', meta);
    return this.view(key);
  }

  removeAvatar(actor: Principal, meta: ClientMeta): Promise<void> {
    return this.replace(actor, null, 'profile.avatar_removed', meta);
  }

  private async replace(
    actor: Principal,
    avatarKey: string | null,
    action: string,
    meta: ClientMeta,
  ): Promise<void> {
    const old = await this.sequelize.transaction(async (transaction) => {
      const user = await this.users.findByPk(actor.userId, {
        attributes: ['id', 'avatarKey'],
        transaction,
        lock: true,
        rejectOnEmpty: true,
      });
      const before = user.avatarKey;
      await user.update({ avatarKey }, { transaction });
      return before;
    });
    // The same request sent twice changes nothing the second time.
    if (old === avatarKey) return;
    if (old) await this.storage.discard(old);
    await this.audit.record({
      action,
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'user',
      targetId: actor.userId,
      meta,
    });
  }

  /** Holds the person's id, so an upload can only ever become their own picture. */
  private key(actor: Principal, uploadId: string): string {
    return `users/${actor.userId}/${uploadId}`;
  }

  private async view(key: string | null): Promise<ProfileView> {
    return { avatarUrl: key && (await this.storage.steadyUrl(key)) };
  }
}
