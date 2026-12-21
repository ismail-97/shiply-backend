import { Injectable, type ExecutionContext } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import {
  AuthenticationError,
  AuthenticationProvider,
  AuthenticationRegistry,
} from '@nestjs/authentication';
import { Op } from 'sequelize';
import { Membership, RefreshToken, Tenant, User } from '../../database/models/index.js';
import { TenantDb } from '../../database/tenant-db.service.js';
import type { Principal } from './auth.types.js';
import { SessionCache } from './session-cache.service.js';
import { TokensService } from './tokens.service.js';

/**
 * Bearer-token authentication. The token only says WHO and WHICH TENANT; the role and the account/membership
 * status are loaded from the database on every request, so suspending a user or changing a role is immediate.
 */
@Injectable()
export class JwtAuthProvider extends AuthenticationProvider<Principal> {
  constructor(
    registry: AuthenticationRegistry,
    private readonly tokens: TokensService,
    private readonly db: TenantDb,
    private readonly sessions: SessionCache,
    @InjectModel(Membership) private readonly memberships: typeof Membership,
    @InjectModel(RefreshToken) private readonly refreshTokens: typeof RefreshToken,
  ) {
    super();
    registry.registerProvider(this);
  }

  async authenticate(context: ExecutionContext) {
    const header = this.header(context, 'authorization');
    if (!header?.startsWith('Bearer ')) return null; // no credentials: the guard answers 401

    const found = await this.identify(header.slice(7));
    if (!found) throw new AuthenticationError('Invalid or expired token');
    return { user: found.principal };
  }

  /** Who an access token belongs to right now, or null. Sockets use this too. */
  async identify(token: string): Promise<{ principal: Principal; expiresAt: number } | null> {
    const claims = await this.tokens.verifyAccess(token);
    if (!claims) return null;
    const expiresAt = claims.exp! * 1000;

    const cached = await this.sessions.get(claims.sid);
    if (cached && cached.userId === claims.sub && cached.tenantId === claims.tid)
      return { principal: cached, expiresAt };

    // The access token outlives logout, so it only counts while its session (refresh family) is live.
    const sessionLive = await this.refreshTokens.findOne({
      where: {
        familyId: claims.sid,
        userId: claims.sub,
        tenantId: claims.tid,
        revokedAt: null,
        expiresAt: { [Op.gt]: new Date() },
      },
      attributes: ['id'],
    });
    if (!sessionLive) return null;

    const membership = await this.db.run({ tenantId: claims.tid, userId: claims.sub }, (tx) =>
      this.memberships.findOne({
        where: { userId: claims.sub, tenantId: claims.tid, status: 'active' },
        include: [User, Tenant],
        transaction: tx,
      }),
    );
    if (!membership || membership.user.status !== 'active') return null;

    const principal: Principal = {
      userId: membership.user.id,
      email: membership.user.email,
      fullName: membership.user.fullName,
      locale: membership.user.locale,
      tenantId: membership.tenantId,
      tenantName: membership.tenant.name,
      role: membership.role,
      customerId: membership.customerId,
      sessionId: claims.sid,
    };
    await this.sessions.put(principal);
    return { principal, expiresAt };
  }

  challenge() {
    return 'Bearer';
  }
}
