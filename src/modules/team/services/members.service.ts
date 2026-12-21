import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction, type WhereOptions } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { SessionCache } from '../../auth/session-cache.service.js';
import { TokensService } from '../../auth/tokens.service.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { paginate, searchWhere, type Paginated } from '../../../common/pagination/index.js';
import { Membership, User } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { ListMembersQuery, UpdateMemberDto } from '../schemas/team.schemas.js';
import type { MemberView } from '../types/team.types.js';
import { canGrant, canManageMember } from '../utils/hierarchy.js';

const toView = (m: Membership): MemberView => ({
  id: m.id,
  userId: m.userId,
  fullName: m.user.fullName,
  email: m.user.email,
  role: m.role,
  status: m.status,
  joinedAt: m.createdAt,
});

@Injectable()
export class MembersService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly tokens: TokensService,
    private readonly sessions: SessionCache,
    @InjectModel(Membership) private readonly memberships: typeof Membership,
  ) {}

  list(actor: Principal, query: ListMembersQuery): Promise<Paginated<MemberView>> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, async (tx) => {
      const filters: WhereOptions[] = [{ tenantId: actor.tenantId }];
      if (query.status) filters.push({ status: query.status });
      if (query.role) filters.push({ role: query.role });
      const search = searchWhere(['$user.full_name$', '$user.email$'], query.q);
      if (search) filters.push(search);

      const page = await paginate(this.memberships, query, {
        where: { [Op.and]: filters },
        include: [
          { model: User, as: 'user', attributes: ['id', 'fullName', 'email'], required: true },
        ],
        sortMap: {
          name: Sequelize.col('user.full_name'),
          email: Sequelize.col('user.email'),
          role: 'role',
          joined: 'createdAt',
        },
        fallbackOrder: [['createdAt', 'ASC']],
        transaction: tx,
      });
      return { items: page.items.map(toView), meta: page.meta };
    });
  }

  async update(
    actor: Principal,
    id: string,
    dto: UpdateMemberDto,
    meta: ClientMeta,
  ): Promise<MemberView> {
    const { view, before } = await this.db.run(
      { tenantId: actor.tenantId, userId: actor.userId },
      async (tx) => {
        const member = await this.mustManage(actor, id, tx);
        // A customer login is tied to its customer record, so its role is not switchable here.
        if (dto.role && member.role === 'customer')
          throw new ApiError(HttpStatus.FORBIDDEN, 'CANNOT_MODIFY_MEMBER');
        if (dto.role && !canGrant(actor.role, dto.role))
          throw new ApiError(HttpStatus.FORBIDDEN, 'CANNOT_GRANT_ROLE');
        const before = { role: member.role, status: member.status };
        await member.update(
          { ...(dto.role && { role: dto.role }), ...(dto.status && { status: dto.status }) },
          { transaction: tx },
        );
        return { view: toView(member), before };
      },
    );

    // Sessions end now; the access token already stops working on its next request (membership is re-read each time).
    if (dto.status === 'suspended' && before.status !== 'suspended') {
      await this.tokens.revokeForUserTenant(view.userId, actor.tenantId);
    }
    if (dto.role && dto.role !== before.role) {
      await this.sessions.evictUserTenant(view.userId, actor.tenantId);
      await this.audit.record({
        action: 'member.role_changed',
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        targetType: 'membership',
        targetId: id,
        metadata: { from: before.role, to: dto.role },
        meta,
      });
    }
    if (dto.status && dto.status !== before.status) {
      await this.audit.record({
        action: dto.status === 'suspended' ? 'member.suspended' : 'member.reactivated',
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        targetType: 'membership',
        targetId: id,
        meta,
      });
    }
    return view;
  }

  async remove(actor: Principal, id: string, meta: ClientMeta): Promise<void> {
    const userId = await this.db.run(
      { tenantId: actor.tenantId, userId: actor.userId },
      async (tx) => {
        const member = await this.mustManage(actor, id, tx);
        await member.destroy({ transaction: tx });
        return member.userId;
      },
    );
    await this.tokens.revokeForUserTenant(userId, actor.tenantId);
    await this.audit.record({
      action: 'member.removed',
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'membership',
      targetId: id,
      meta,
    });
  }

  /** Loads a member of the actor's company that the actor is allowed to change. */
  private async mustManage(actor: Principal, id: string, tx: Transaction): Promise<Membership> {
    const member = await this.memberships.findOne({
      where: { id, tenantId: actor.tenantId },
      include: [{ model: User, as: 'user' }],
      transaction: tx,
    });
    if (!member) throw new ApiError(HttpStatus.NOT_FOUND, 'MEMBER_NOT_FOUND');
    if (member.userId === actor.userId)
      throw new ApiError(HttpStatus.FORBIDDEN, 'CANNOT_MODIFY_SELF');
    if (!canManageMember(actor.role, member.role))
      throw new ApiError(HttpStatus.FORBIDDEN, 'CANNOT_MODIFY_MEMBER');
    return member;
  }
}
