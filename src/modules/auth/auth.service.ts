import { randomBytes, randomUUID } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/sequelize';
import { UniqueConstraintError } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AuditService } from '../audit/audit.service.js';
import { ApiError } from '../../common/api-error.js';
import type { ClientMeta } from '../../common/client-meta.js';
import type { Env } from '../../config/env.js';
import { TenantDb } from '../../database/tenant-db.service.js';
import { Membership, Tenant, User } from '../../database/models/index.js';
import { MailService } from '../mail/mail.service.js';
import type {
  EmailOnlyDto,
  LoginDto,
  ResetPasswordDto,
  SelectTenantDto,
  SignupDto,
  SwitchTenantDto,
  VerifyEmailDto,
} from './auth.schemas.js';
import type { Principal } from './auth.types.js';
import { PasswordService } from './password.service.js';
import { TokensService } from './tokens.service.js';

const VERIFY_EMAIL_TTL_MS = 24 * 3_600_000;
const RESET_PASSWORD_TTL_MS = 60 * 60_000;

export interface SessionBody {
  status: 'authenticated';
  accessToken: string;
  expiresIn: number;
  user: { id: string; email: string; fullName: string; locale: string };
  tenant: { id: string; name: string };
  role: string;
}

export interface TenantChoiceBody {
  status: 'select_tenant';
  selectionToken: string;
  tenants: { id: string; name: string; role: string }[];
}

/** `refreshToken` is delivered as an httpOnly cookie by the controller, never in the JSON body. */
export type AuthResult =
  | { body: SessionBody; refreshToken: string }
  | { body: TenantChoiceBody; refreshToken?: undefined };

type MembershipWithTenant = Membership & { tenant: Tenant };

function uniqueConstraint(err: unknown): string | undefined {
  return err instanceof UniqueConstraintError
    ? (err.original as { constraint?: string } | undefined)?.constraint
    : undefined;
}

/**
 * Internal, never user-facing handle (the column is unique and NOT NULL). Not part of any URL, so the
 * user doesn't choose it. Non-latin names (Arabic) fall back to "company"; a random suffix keeps it unique.
 */
function generateSlug(companyName: string): string {
  const base = companyName
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 22)
    .replace(/-+$/, '');
  return `${base.length >= 2 ? base : 'company'}-${randomBytes(4).toString('hex')}`;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly frontendUrl: string;

  constructor(
    config: ConfigService<Env, true>,
    private readonly sequelize: Sequelize,
    private readonly db: TenantDb,
    private readonly passwords: PasswordService,
    private readonly tokens: TokensService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    @InjectModel(User) private readonly users: typeof User,
    @InjectModel(Tenant) private readonly tenants: typeof Tenant,
    @InjectModel(Membership) private readonly memberships: typeof Membership,
  ) {
    this.frontendUrl = config.get('FRONTEND_URL', { infer: true }).replace(/\/$/, '');
  }

  // ------------------------------------------------------------------ signup
  /** Creates the company (tenant), its owner account and a verification email. No session until verified. */
  async signup(dto: SignupDto, meta: ClientMeta): Promise<void> {
    const passwordHash = await this.passwords.hash(dto.password);

    for (let attempt = 1; ; attempt++) {
      const tenantId = randomUUID();
      let userId = '';
      let verifyToken = '';
      try {
        await this.db.run({ tenantId }, async (tx) => {
          await this.tenants.create(
            { id: tenantId, name: dto.companyName, slug: generateSlug(dto.companyName) },
            { transaction: tx },
          );
          const user = await this.users.create(
            { email: dto.email, passwordHash, fullName: dto.fullName, locale: dto.locale },
            { transaction: tx },
          );
          await this.memberships.create(
            { userId: user.id, tenantId, role: 'owner' },
            { transaction: tx },
          );
          verifyToken = await this.tokens.issueAuthToken(
            user.id,
            'verify_email',
            VERIFY_EMAIL_TTL_MS,
            tx,
          );
          userId = user.id;
        });
      } catch (err) {
        const constraint = uniqueConstraint(err);
        if (constraint === 'users_email_key')
          throw new ApiError(HttpStatus.CONFLICT, 'EMAIL_TAKEN');
        // The internal handle is random-suffixed, so a clash is vanishingly rare: just try again.
        if (constraint === 'tenants_slug_key' && attempt < 3) continue;
        throw err;
      }

      await this.audit.record({
        action: 'signup',
        tenantId,
        actorUserId: userId,
        targetType: 'tenant',
        targetId: tenantId,
        meta,
      });
      void this.mail.sendVerifyEmail({
        to: dto.email,
        fullName: dto.fullName,
        locale: dto.locale,
        verifyUrl: `${this.frontendUrl}/verify-email?token=${verifyToken}`,
      });
      return;
    }
  }

  // ------------------------------------------------------------------- login
  async login(dto: LoginDto, meta: ClientMeta): Promise<AuthResult> {
    const user = await this.users.findOne({ where: { email: dto.email } });
    // Always runs one bcrypt comparison (dummy hash when the account is unknown): no timing oracle.
    const valid = await this.passwords.verify(dto.password, user?.passwordHash);

    if (!user || !valid || user.status !== 'active') {
      await this.audit.record({
        action: 'login.failed',
        actorUserId: user?.id ?? null,
        metadata: { email: dto.email },
        meta,
      });
      throw new ApiError(HttpStatus.UNAUTHORIZED, 'INVALID_CREDENTIALS');
    }
    if (!user.emailVerifiedAt) {
      await this.audit.record({ action: 'login.blocked_unverified', actorUserId: user.id, meta });
      throw new ApiError(HttpStatus.FORBIDDEN, 'EMAIL_NOT_VERIFIED');
    }

    const memberships = await this.activeMemberships(user.id);
    if (memberships.length === 0) throw new ApiError(HttpStatus.FORBIDDEN, 'NO_ACTIVE_MEMBERSHIP');

    if (memberships.length === 1) return this.startSession(user, memberships[0], meta);

    return {
      body: {
        status: 'select_tenant',
        selectionToken: await this.tokens.signSelection(user.id),
        tenants: memberships.map((m) => ({ id: m.tenantId, name: m.tenant.name, role: m.role })),
      },
    };
  }

  async selectTenant(dto: SelectTenantDto, meta: ClientMeta): Promise<AuthResult> {
    const userId = await this.tokens.verifySelection(dto.selectionToken);
    if (!userId) throw new ApiError(HttpStatus.UNAUTHORIZED, 'INVALID_SELECTION_TOKEN');

    const user = await this.users.findByPk(userId);
    if (!user || user.status !== 'active' || !user.emailVerifiedAt) {
      throw new ApiError(HttpStatus.UNAUTHORIZED, 'INVALID_SELECTION_TOKEN');
    }
    const chosen = (await this.activeMemberships(userId)).find((m) => m.tenantId === dto.tenantId);
    if (!chosen) throw new ApiError(HttpStatus.FORBIDDEN, 'NOT_A_MEMBER');
    return this.startSession(user, chosen, meta);
  }

  /** Authenticated user moves to another company they belong to; the old session ends. */
  async switchTenant(
    principal: Principal,
    dto: SwitchTenantDto,
    meta: ClientMeta,
  ): Promise<AuthResult> {
    const user = await this.users.findByPk(principal.userId);
    const chosen = (await this.activeMemberships(principal.userId)).find(
      (m) => m.tenantId === dto.tenantId,
    );
    if (!user || !chosen) throw new ApiError(HttpStatus.FORBIDDEN, 'NOT_A_MEMBER');
    await this.tokens.revokeFamily(principal.sessionId);
    return this.startSession(user, chosen, meta);
  }

  // ----------------------------------------------------------------- refresh
  async refresh(rawToken: string | undefined, meta: ClientMeta): Promise<AuthResult> {
    if (!rawToken) throw new ApiError(HttpStatus.UNAUTHORIZED, 'INVALID_REFRESH_TOKEN');

    const rotated = await this.tokens.rotateRefresh(rawToken, meta);
    if (!rotated.ok) {
      if (rotated.reason === 'reuse') {
        await this.audit.record({
          action: 'token.refresh_reuse_detected',
          tenantId: rotated.tenantId,
          actorUserId: rotated.userId,
          meta,
        });
      }
      throw new ApiError(
        HttpStatus.UNAUTHORIZED,
        rotated.reason === 'race' ? 'REFRESH_RACE' : 'INVALID_REFRESH_TOKEN',
      );
    }

    // Role/status may have changed since the session started: re-check at every refresh.
    const user = await this.users.findByPk(rotated.userId);
    const membership = await this.db.run(
      { tenantId: rotated.tenantId, userId: rotated.userId },
      (tx) =>
        this.memberships.findOne({
          where: { userId: rotated.userId, tenantId: rotated.tenantId, status: 'active' },
          include: [Tenant],
          transaction: tx,
        }),
    );
    if (!user || user.status !== 'active' || !membership) {
      await this.tokens.revokeFamily(rotated.familyId);
      throw new ApiError(HttpStatus.UNAUTHORIZED, 'INVALID_REFRESH_TOKEN');
    }

    const access = await this.tokens.signAccess(user.id, rotated.tenantId, rotated.familyId);
    return {
      refreshToken: rotated.refreshToken,
      body: this.sessionBody(user, membership as MembershipWithTenant, access),
    };
  }

  // ------------------------------------------------------------------ logout
  async logout(rawToken: string | undefined, meta: ClientMeta): Promise<void> {
    if (!rawToken) return;
    const revoked = await this.tokens.revokeByRaw(rawToken);
    if (revoked)
      await this.audit.record({
        action: 'logout',
        tenantId: revoked.tenantId,
        actorUserId: revoked.userId,
        meta,
      });
  }

  async logoutAll(principal: Principal, meta: ClientMeta): Promise<void> {
    await this.tokens.revokeAllForUser(principal.userId);
    await this.audit.record({
      action: 'logout_all',
      tenantId: principal.tenantId,
      actorUserId: principal.userId,
      meta,
    });
  }

  // ---------------------------------------------------------- email verification
  async verifyEmail(dto: VerifyEmailDto, meta: ClientMeta): Promise<void> {
    const userId = await this.sequelize.transaction(async (tx) => {
      const id = await this.tokens.consumeAuthToken(dto.token, 'verify_email', tx);
      if (id)
        await this.users.update(
          { emailVerifiedAt: new Date() },
          { where: { id, emailVerifiedAt: null }, transaction: tx },
        );
      return id;
    });
    if (!userId) throw new ApiError(HttpStatus.BAD_REQUEST, 'INVALID_TOKEN');
    await this.audit.record({ action: 'email.verified', actorUserId: userId, meta });
  }

  /** Always succeeds from the caller's point of view; the work happens after the response. */
  resendVerification(dto: EmailOnlyDto): void {
    this.defer('resendVerification', async () => {
      const user = await this.users.findOne({ where: { email: dto.email } });
      if (!user || user.status !== 'active' || user.emailVerifiedAt) return;
      const token = await this.sequelize.transaction((tx) =>
        this.tokens.issueAuthToken(user.id, 'verify_email', VERIFY_EMAIL_TTL_MS, tx),
      );
      await this.mail.sendVerifyEmail({
        to: user.email,
        fullName: user.fullName,
        locale: user.locale,
        verifyUrl: `${this.frontendUrl}/verify-email?token=${token}`,
      });
    });
  }

  // ---------------------------------------------------------- password reset
  /** Same response whether or not the account exists; the work happens after the response (no timing leak). */
  forgotPassword(dto: EmailOnlyDto, meta: ClientMeta): void {
    this.defer('forgotPassword', async () => {
      const user = await this.users.findOne({ where: { email: dto.email } });
      if (!user || user.status !== 'active') return;
      const token = await this.sequelize.transaction((tx) =>
        this.tokens.issueAuthToken(user.id, 'reset_password', RESET_PASSWORD_TTL_MS, tx),
      );
      await this.audit.record({ action: 'password.reset_requested', actorUserId: user.id, meta });
      await this.mail.sendResetPassword({
        to: user.email,
        fullName: user.fullName,
        locale: user.locale,
        resetUrl: `${this.frontendUrl}/reset-password?token=${token}`,
      });
    });
  }

  async resetPassword(dto: ResetPasswordDto, meta: ClientMeta): Promise<void> {
    const passwordHash = await this.passwords.hash(dto.password);

    const user = await this.sequelize.transaction(async (tx) => {
      const userId = await this.tokens.consumeAuthToken(dto.token, 'reset_password', tx);
      if (!userId) return null;
      const found = await this.users.findByPk(userId, { transaction: tx });
      if (!found || found.status !== 'active') return null;

      const now = new Date();
      await found.update(
        // Receiving the reset email proves control of the address, so it also counts as verification.
        { passwordHash, passwordChangedAt: now, emailVerifiedAt: found.emailVerifiedAt ?? now },
        { transaction: tx },
      );
      await this.tokens.invalidateAuthTokens(userId, ['reset_password', 'verify_email'], tx);
      await this.tokens.revokeAllForUser(userId, tx); // every device must sign in again
      return found;
    });
    if (!user) throw new ApiError(HttpStatus.BAD_REQUEST, 'INVALID_TOKEN');

    await this.audit.record({ action: 'password.reset', actorUserId: user.id, meta });
    void this.mail.sendPasswordChanged({
      to: user.email,
      fullName: user.fullName,
      locale: user.locale,
    });
  }

  // ---------------------------------------------------------------------- me
  async me(principal: Principal) {
    const memberships = await this.activeMemberships(principal.userId);
    return {
      user: {
        id: principal.userId,
        email: principal.email,
        fullName: principal.fullName,
        locale: principal.locale,
      },
      tenant: { id: principal.tenantId, name: principal.tenantName },
      role: principal.role,
      tenants: memberships.map((m) => ({ id: m.tenantId, name: m.tenant.name, role: m.role })),
    };
  }

  /** Signs a user in to a company they belong to, without a password (after an invitation proves their email). */
  async startSessionForUser(
    userId: string,
    tenantId: string,
    meta: ClientMeta,
  ): Promise<AuthResult> {
    const user = await this.users.findByPk(userId);
    const membership = (await this.activeMemberships(userId)).find((m) => m.tenantId === tenantId);
    if (!user || !membership) throw new ApiError(HttpStatus.FORBIDDEN, 'NOT_A_MEMBER');
    return this.startSession(user, membership, meta);
  }

  // ----------------------------------------------------------------- helpers
  private activeMemberships(userId: string): Promise<MembershipWithTenant[]> {
    // userId-only context: RLS lets a user read their own memberships across tenants.
    return this.db.run({ userId }, (tx) =>
      this.memberships.findAll({
        where: { userId, status: 'active' },
        include: [Tenant],
        order: [['createdAt', 'ASC']],
        transaction: tx,
      }),
    ) as Promise<MembershipWithTenant[]>;
  }

  private async startSession(
    user: User,
    membership: MembershipWithTenant,
    meta: ClientMeta,
  ): Promise<AuthResult> {
    const { raw, familyId } = await this.tokens.issueRefresh({
      userId: user.id,
      tenantId: membership.tenantId,
      meta,
    });
    const access = await this.tokens.signAccess(user.id, membership.tenantId, familyId);
    await this.audit.record({
      action: 'login.success',
      tenantId: membership.tenantId,
      actorUserId: user.id,
      meta,
    });
    return { refreshToken: raw, body: this.sessionBody(user, membership, access) };
  }

  private sessionBody(
    user: User,
    membership: MembershipWithTenant,
    access: { accessToken: string; expiresIn: number },
  ): SessionBody {
    return {
      status: 'authenticated',
      ...access,
      user: { id: user.id, email: user.email, fullName: user.fullName, locale: user.locale },
      tenant: { id: membership.tenant.id, name: membership.tenant.name },
      role: membership.role,
    };
  }

  private defer(label: string, work: () => Promise<void>): void {
    setImmediate(() => {
      work().catch((err: unknown) => this.logger.error(`${label} failed`, err as Error));
    });
  }
}
