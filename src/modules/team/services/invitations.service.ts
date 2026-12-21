import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/sequelize';
import {
  Op,
  QueryTypes,
  UniqueConstraintError,
  type Transaction,
  type WhereOptions,
} from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AuditService } from '../../audit/audit.service.js';
import { AuthService, type AuthResult } from '../../auth/auth.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { PasswordService } from '../../auth/password.service.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { randomToken, sha256 } from '../../../common/crypto.util.js';
import { paginate, searchWhere, type Paginated } from '../../../common/pagination/index.js';
import type { Env } from '../../../config/env.js';
import { Customer, Invitation, Membership, User } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { MailService } from '../../mail/mail.service.js';
import type {
  AcceptInvitationDto,
  CreateInvitationDto,
  ListInvitationsQuery,
  RegisterInvitationDto,
} from '../schemas/team.schemas.js';
import type { InvitationRole } from '../../../database/models/roles.js';
import type { InvitationStatus, InvitationView } from '../types/team.types.js';
import { canGrant } from '../utils/hierarchy.js';

const INVITATION_TTL_MS = 7 * 24 * 3_600_000;

/** One row of `invitation_by_token()` (see migration 002). */
interface TokenRow {
  id: string;
  tenant_id: string;
  tenant_name: string;
  email: string;
  role: Invitation['role'];
  customer_id: string | null;
  inviter_name: string;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
  account_exists: boolean;
  account_verified: boolean;
}

const statusOf = (
  i: Pick<Invitation, 'acceptedAt' | 'revokedAt' | 'expiresAt'>,
): InvitationStatus =>
  i.acceptedAt
    ? 'accepted'
    : i.revokedAt
      ? 'revoked'
      : i.expiresAt.getTime() <= Date.now()
        ? 'expired'
        : 'pending';

const toView = (i: Invitation, inviterName: string): InvitationView => ({
  id: i.id,
  email: i.email,
  role: i.role,
  status: statusOf(i),
  invitedBy: inviterName,
  createdAt: i.createdAt,
  expiresAt: i.expiresAt,
});

@Injectable()
export class InvitationsService {
  private readonly frontendUrl: string;

  constructor(
    config: ConfigService<Env, true>,
    private readonly sequelize: Sequelize,
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly auth: AuthService,
    private readonly passwords: PasswordService,
    @InjectModel(Invitation) private readonly invitations: typeof Invitation,
    @InjectModel(Membership) private readonly memberships: typeof Membership,
    @InjectModel(User) private readonly users: typeof User,
    @InjectModel(Customer) private readonly customers: typeof Customer,
  ) {
    this.frontendUrl = config.get('FRONTEND_URL', { infer: true }).replace(/\/$/, '');
  }

  // ------------------------------------------------------------ managing (owner / admin)
  list(actor: Principal, query: ListInvitationsQuery): Promise<Paginated<InvitationView>> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, async (tx) => {
      const now = new Date();
      const filters: WhereOptions[] = [{ tenantId: actor.tenantId }];
      if (query.status === 'accepted') filters.push({ acceptedAt: { [Op.ne]: null } });
      if (query.status === 'revoked')
        filters.push({ acceptedAt: null, revokedAt: { [Op.ne]: null } });
      if (query.status === 'pending')
        filters.push({ acceptedAt: null, revokedAt: null, expiresAt: { [Op.gt]: now } });
      if (query.status === 'expired')
        filters.push({ acceptedAt: null, revokedAt: null, expiresAt: { [Op.lte]: now } });
      const search = searchWhere(['email'], query.q);
      if (search) filters.push(search);

      const page = await paginate(this.invitations, query, {
        where: { [Op.and]: filters },
        include: [{ model: User, as: 'inviter', attributes: ['id', 'fullName'], required: true }],
        sortMap: { email: 'email', role: 'role', created: 'createdAt' },
        transaction: tx,
      });
      return { items: page.items.map((i) => toView(i, i.inviter.fullName)), meta: page.meta };
    });
  }

  create(actor: Principal, dto: CreateInvitationDto, meta: ClientMeta): Promise<InvitationView> {
    return this.issue(actor, { email: dto.email, role: dto.role, customerId: null }, meta);
  }

  /** Portal access for one customer: the invitation carries the customer record the new login is tied to. */
  createForCustomer(
    actor: Principal,
    customerId: string,
    email: string,
    meta: ClientMeta,
  ): Promise<InvitationView> {
    return this.issue(actor, { email, role: 'customer', customerId }, meta);
  }

  private async issue(
    actor: Principal,
    input: { email: string; role: InvitationRole; customerId: string | null },
    meta: ClientMeta,
  ): Promise<InvitationView> {
    if (!canGrant(actor.role, input.role))
      throw new ApiError(HttpStatus.FORBIDDEN, 'CANNOT_GRANT_ROLE');

    const { invitation, raw } = await this.db.run(
      { tenantId: actor.tenantId, userId: actor.userId },
      async (tx) => {
        if (input.customerId) {
          const customer = await this.customers.findOne({
            where: { id: input.customerId, tenantId: actor.tenantId, archivedAt: null },
            transaction: tx,
          });
          if (!customer) throw new ApiError(HttpStatus.NOT_FOUND, 'CUSTOMER_NOT_FOUND');
          const linked = await this.memberships.findOne({
            where: { customerId: input.customerId },
            transaction: tx,
          });
          if (linked) throw new ApiError(HttpStatus.CONFLICT, 'PORTAL_ALREADY_INVITED');
          // One open invitation per customer: a new link replaces the old one.
          await this.invitations.update(
            { revokedAt: new Date() },
            {
              where: { customerId: input.customerId, acceptedAt: null, revokedAt: null },
              transaction: tx,
            },
          );
        }
        const existing = await this.memberships.findOne({
          where: { tenantId: actor.tenantId },
          include: [{ model: User, as: 'user', where: { email: input.email }, required: true }],
          transaction: tx,
        });
        if (existing) throw new ApiError(HttpStatus.CONFLICT, 'ALREADY_MEMBER');

        // Re-inviting replaces the open invitation: only the newest link works.
        await this.invitations.update(
          { revokedAt: new Date() },
          {
            where: {
              tenantId: actor.tenantId,
              email: input.email,
              acceptedAt: null,
              revokedAt: null,
            },
            transaction: tx,
          },
        );
        const raw = randomToken();
        const invitation = await this.invitations.create(
          {
            tenantId: actor.tenantId,
            email: input.email,
            role: input.role,
            customerId: input.customerId,
            tokenHash: sha256(raw),
            invitedBy: actor.userId,
            expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
          },
          { transaction: tx },
        );
        return { invitation, raw };
      },
    );

    await this.audit.record({
      action: 'invitation.created',
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'invitation',
      targetId: invitation.id,
      metadata: { email: input.email, role: input.role, customerId: input.customerId },
      meta,
    });
    this.sendInvite(actor, input.email, input.role, raw);
    return toView(invitation, actor.fullName);
  }

  async resend(actor: Principal, id: string, meta: ClientMeta): Promise<InvitationView> {
    const { invitation, raw } = await this.db.run(
      { tenantId: actor.tenantId, userId: actor.userId },
      async (tx) => {
        const invitation = await this.openInvitation(actor, id, tx);
        if (!canGrant(actor.role, invitation.role))
          throw new ApiError(HttpStatus.FORBIDDEN, 'CANNOT_GRANT_ROLE');
        const raw = randomToken();
        await invitation.update(
          { tokenHash: sha256(raw), expiresAt: new Date(Date.now() + INVITATION_TTL_MS) },
          { transaction: tx },
        );
        return { invitation, raw };
      },
    );
    await this.audit.record({
      action: 'invitation.resent',
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'invitation',
      targetId: id,
      meta,
    });
    this.sendInvite(actor, invitation.email, invitation.role, raw);
    return toView(invitation, actor.fullName);
  }

  async revoke(actor: Principal, id: string, meta: ClientMeta): Promise<void> {
    await this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, async (tx) => {
      const invitation = await this.openInvitation(actor, id, tx);
      await invitation.update({ revokedAt: new Date() }, { transaction: tx });
    });
    await this.audit.record({
      action: 'invitation.revoked',
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'invitation',
      targetId: id,
      meta,
    });
  }

  // ----------------------------------------------------------- the invitee (no tenant yet)
  /** What the accept page shows. Any invalid, used, revoked or expired link gets the same answer. */
  async preview(rawToken: string) {
    const row = await this.pending(rawToken);
    return {
      email: row.email,
      role: row.role,
      companyName: row.tenant_name,
      inviterName: row.inviter_name,
      // An unverified account was never proven to belong to anyone: the invitee registers over it.
      accountExists: row.account_verified,
    };
  }

  /**
   * New person: creates the account (the link already proves their email) and joins the company.
   * If someone signed up with this address earlier but never verified it, that account is deleted first
   * (the link proves the address, the sign-up never did), so whoever created it loses access.
   */
  async register(dto: RegisterInvitationDto, meta: ClientMeta): Promise<AuthResult> {
    const row = await this.pending(dto.token);
    if (row.account_verified) throw new ApiError(HttpStatus.CONFLICT, 'ACCOUNT_EXISTS');

    const passwordHash = await this.passwords.hash(dto.password);
    let userId = '';
    let replaced = false;
    try {
      await this.db.run({ tenantId: row.tenant_id }, async (tx) => {
        const user = await this.claimAccount(row.email, passwordHash, dto, tx);
        userId = user.id;
        replaced = row.account_exists;
        await this.join(row, user.id, tx);
      });
    } catch (err) {
      if (err instanceof UniqueConstraintError)
        throw new ApiError(HttpStatus.CONFLICT, 'ACCOUNT_EXISTS');
      throw err;
    }
    await this.audit.record({
      action: 'invitation.accepted',
      tenantId: row.tenant_id,
      actorUserId: userId,
      targetType: 'invitation',
      targetId: row.id,
      metadata: replaced ? { replacedUnverifiedAccount: true } : undefined,
      meta,
    });
    return this.auth.startSessionForUser(userId, row.tenant_id, meta);
  }

  /** Existing, signed-in person: joins the company. The invitation must have been sent to their address. */
  async accept(
    actor: Principal,
    dto: AcceptInvitationDto,
    meta: ClientMeta,
  ): Promise<{ tenant: { id: string; name: string } }> {
    const row = await this.pending(dto.token);
    if (row.email.toLowerCase() !== actor.email.toLowerCase())
      throw new ApiError(HttpStatus.FORBIDDEN, 'EMAIL_MISMATCH');

    await this.db.run({ tenantId: row.tenant_id, userId: actor.userId }, async (tx) => {
      const already = await this.memberships.findOne({
        where: { tenantId: row.tenant_id, userId: actor.userId },
        transaction: tx,
      });
      if (already) throw new ApiError(HttpStatus.CONFLICT, 'ALREADY_MEMBER');
      await this.join(row, actor.userId, tx);
    });
    await this.audit.record({
      action: 'invitation.accepted',
      tenantId: row.tenant_id,
      actorUserId: actor.userId,
      targetType: 'invitation',
      targetId: row.id,
      meta,
    });
    return { tenant: { id: row.tenant_id, name: row.tenant_name } };
  }

  // ----------------------------------------------------------------------------- helpers
  /** Creates the invitee's account, first deleting any never-verified account (and its empty company) on that address. */
  private async claimAccount(
    email: string,
    passwordHash: string,
    dto: RegisterInvitationDto,
    tx: Transaction,
  ): Promise<User> {
    await this.sequelize.query('SELECT * FROM purge_unverified_accounts(now(), :email)', {
      replacements: { email },
      transaction: tx,
      type: QueryTypes.SELECT,
    });
    return this.users.create(
      {
        email,
        passwordHash,
        fullName: dto.fullName,
        locale: dto.locale,
        emailVerifiedAt: new Date(),
        passwordChangedAt: new Date(),
      },
      { transaction: tx },
    );
  }

  /** Marks the invitation used and creates the membership; the conditional update makes a double accept fail. */
  private async join(row: TokenRow, userId: string, tx: Transaction): Promise<void> {
    const [claimed] = await this.invitations.update(
      { acceptedAt: new Date() },
      { where: { id: row.id, acceptedAt: null, revokedAt: null }, transaction: tx },
    );
    if (claimed !== 1) throw new ApiError(HttpStatus.BAD_REQUEST, 'INVALID_INVITATION');
    await this.memberships.create(
      { userId, tenantId: row.tenant_id, role: row.role, customerId: row.customer_id },
      { transaction: tx },
    );
  }

  private async pending(rawToken: string): Promise<TokenRow> {
    const [row] = await this.sequelize.query<TokenRow>('SELECT * FROM invitation_by_token(:hash)', {
      replacements: { hash: sha256(rawToken) },
      type: QueryTypes.SELECT,
    });
    const usable =
      row && !row.accepted_at && !row.revoked_at && new Date(row.expires_at).getTime() > Date.now();
    if (!usable) throw new ApiError(HttpStatus.BAD_REQUEST, 'INVALID_INVITATION');
    return row;
  }

  private async openInvitation(actor: Principal, id: string, tx: Transaction): Promise<Invitation> {
    const invitation = await this.invitations.findOne({
      where: { id, tenantId: actor.tenantId, acceptedAt: null, revokedAt: null },
      transaction: tx,
    });
    if (!invitation) throw new ApiError(HttpStatus.NOT_FOUND, 'INVITATION_NOT_FOUND');
    return invitation;
  }

  private sendInvite(actor: Principal, to: string, role: string, rawToken: string): void {
    void this.mail.sendInvitation({
      to,
      inviterName: actor.fullName,
      companyName: actor.tenantName,
      role,
      locale: actor.locale,
      acceptUrl: `${this.frontendUrl}/accept-invitation?token=${rawToken}`,
    });
  }
}
