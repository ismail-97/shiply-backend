import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import type { ClientMeta } from '../../common/client-meta.js';
import { randomToken, sha256 } from '../../common/crypto.util.js';
import type { Env } from '../../config/env.js';
import { AuthToken, RefreshToken } from '../../database/models/index.js';
import { SessionCache } from './session-cache.service.js';

/** A rotated refresh token presented again within this window is treated as a client race, not theft. */
const REUSE_GRACE_MS = 10_000;
const SELECTION_TTL_SECONDS = 300;

export interface AccessClaims {
  sub: string;
  tid: string;
  sid: string;
  typ: 'access';
  /** Added by the JWT library, in seconds. */
  exp?: number;
}

export type RotateResult =
  | { ok: true; userId: string; tenantId: string; familyId: string; refreshToken: string }
  | { ok: false; reason: 'unknown' | 'expired' | 'race' }
  | { ok: false; reason: 'reuse'; userId: string; tenantId: string };

@Injectable()
export class TokensService {
  private readonly accessTtl: number;
  private readonly refreshTtlMs: number;

  constructor(
    config: ConfigService<Env, true>,
    private readonly jwt: JwtService,
    private readonly sequelize: Sequelize,
    private readonly sessions: SessionCache,
    @InjectModel(RefreshToken) private readonly refreshTokens: typeof RefreshToken,
    @InjectModel(AuthToken) private readonly authTokens: typeof AuthToken,
  ) {
    this.accessTtl = config.get('ACCESS_TOKEN_TTL_SECONDS', { infer: true });
    this.refreshTtlMs = config.get('REFRESH_TOKEN_TTL_DAYS', { infer: true }) * 86_400_000;
  }

  get refreshTtlMilliseconds(): number {
    return this.refreshTtlMs;
  }

  // ---------------------------------------------------------------- access JWT
  async signAccess(userId: string, tenantId: string, sessionId: string) {
    const claims: AccessClaims = { sub: userId, tid: tenantId, sid: sessionId, typ: 'access' };
    return {
      accessToken: await this.jwt.signAsync(claims, { expiresIn: this.accessTtl }),
      expiresIn: this.accessTtl,
    };
  }

  async verifyAccess(token: string): Promise<AccessClaims | null> {
    try {
      const claims = await this.jwt.verifyAsync<AccessClaims>(token);
      return claims.typ === 'access' && claims.sub && claims.tid && claims.sid ? claims : null;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------- tenant-selection token
  /** Proves "this person just entered the right password" between login and choosing a tenant. */
  signSelection(userId: string): Promise<string> {
    return this.jwt.signAsync(
      { sub: userId, typ: 'tenant_select' },
      { expiresIn: SELECTION_TTL_SECONDS },
    );
  }

  async verifySelection(token: string): Promise<string | null> {
    try {
      const claims = await this.jwt.verifyAsync<{ sub: string; typ: string }>(token);
      return claims.typ === 'tenant_select' ? claims.sub : null;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------ refresh tokens
  /** Starts a new session (new family) or continues one (rotation). Returns the raw token (stored hashed). */
  async issueRefresh(
    args: { userId: string; tenantId: string; familyId?: string; meta?: ClientMeta },
    transaction?: Transaction,
  ) {
    const raw = randomToken();
    const familyId = args.familyId ?? randomUUID();
    const row = await this.refreshTokens.create(
      {
        userId: args.userId,
        tenantId: args.tenantId,
        familyId,
        tokenHash: sha256(raw),
        expiresAt: new Date(Date.now() + this.refreshTtlMs),
        ip: args.meta?.ip ?? null,
        userAgent: args.meta?.userAgent ?? null,
      },
      { transaction },
    );
    return { raw, familyId, id: row.id };
  }

  /**
   * Spend a refresh token and issue its successor. The outcome is returned (not thrown) so that the
   * revocation caused by a detected reuse is committed before the caller answers 401.
   */
  async rotateRefresh(raw: string, meta: ClientMeta): Promise<RotateResult> {
    return this.sequelize.transaction(async (tx): Promise<RotateResult> => {
      const current = await this.refreshTokens.findOne({
        where: { tokenHash: sha256(raw) },
        transaction: tx,
        lock: tx.LOCK.UPDATE, // serialises concurrent refreshes with the same token
      });
      if (!current) return { ok: false, reason: 'unknown' };

      if (current.revokedAt) {
        const recentlyRotated =
          current.replacedBy && Date.now() - current.revokedAt.getTime() < REUSE_GRACE_MS;
        if (recentlyRotated) return { ok: false, reason: 'race' };
        // A spent token came back: assume it was stolen and end the whole session family.
        await this.revokeFamily(current.familyId, tx);
        return { ok: false, reason: 'reuse', userId: current.userId, tenantId: current.tenantId };
      }
      if (current.expiresAt.getTime() <= Date.now()) return { ok: false, reason: 'expired' };

      const next = await this.issueRefresh(
        { userId: current.userId, tenantId: current.tenantId, familyId: current.familyId, meta },
        tx,
      );
      await current.update({ revokedAt: new Date(), replacedBy: next.id }, { transaction: tx });
      return {
        ok: true,
        userId: current.userId,
        tenantId: current.tenantId,
        familyId: current.familyId,
        refreshToken: next.raw,
      };
    });
  }

  async revokeFamily(familyId: string, transaction?: Transaction): Promise<void> {
    await this.refreshTokens.update(
      { revokedAt: new Date() },
      { where: { familyId, revokedAt: null }, transaction },
    );
    await this.afterCommit(transaction, () => this.sessions.evictSession(familyId));
  }

  async revokeByRaw(raw: string): Promise<{ userId: string; tenantId: string } | null> {
    const row = await this.refreshTokens.findOne({ where: { tokenHash: sha256(raw) } });
    if (!row) return null;
    await this.revokeFamily(row.familyId);
    return { userId: row.userId, tenantId: row.tenantId };
  }

  /** Ends every session a user has in one company (suspension, removal). Other companies are untouched. */
  async revokeForUserTenant(userId: string, tenantId: string): Promise<void> {
    await this.refreshTokens.update(
      { revokedAt: new Date() },
      { where: { userId, tenantId, revokedAt: null } },
    );
    await this.sessions.evictUserTenant(userId, tenantId);
  }

  async revokeAllForUser(userId: string, transaction?: Transaction): Promise<void> {
    await this.refreshTokens.update(
      { revokedAt: new Date() },
      { where: { userId, revokedAt: null }, transaction },
    );
    await this.afterCommit(transaction, () => this.sessions.evictUser(userId));
  }

  /** Evicting before the commit would let a concurrent request re-cache the still-valid session. */
  private async afterCommit(
    transaction: Transaction | undefined,
    evict: () => Promise<void>,
  ): Promise<void> {
    if (transaction) transaction.afterCommit(evict);
    else await evict();
  }

  // ------------------------------------------ email verification / password reset
  async invalidateAuthTokens(
    userId: string,
    types: AuthToken['type'] | AuthToken['type'][],
    transaction: Transaction,
  ): Promise<void> {
    await this.authTokens.update(
      { usedAt: new Date() },
      { where: { userId, type: types, usedAt: null }, transaction },
    );
  }

  async issueAuthToken(
    userId: string,
    type: AuthToken['type'],
    ttlMs: number,
    transaction: Transaction,
  ): Promise<string> {
    // Only the newest link works: invalidate anything still outstanding.
    await this.authTokens.update(
      { usedAt: new Date() },
      { where: { userId, type, usedAt: null }, transaction },
    );
    const raw = randomToken();
    await this.authTokens.create(
      { userId, type, tokenHash: sha256(raw), expiresAt: new Date(Date.now() + ttlMs) },
      { transaction },
    );
    return raw;
  }

  /** Single use: marks the token used and returns its owner, or null if unknown / used / expired. */
  async consumeAuthToken(
    raw: string,
    type: AuthToken['type'],
    transaction: Transaction,
  ): Promise<string | null> {
    const row = await this.authTokens.findOne({
      where: { tokenHash: sha256(raw), type, usedAt: null, expiresAt: { [Op.gt]: new Date() } },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!row) return null;
    await row.update({ usedAt: new Date() }, { transaction });
    return row.userId;
  }
}
