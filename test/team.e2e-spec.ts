import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { QueryTypes } from 'sequelize';
import type { Sequelize } from 'sequelize-typescript';
import request from 'supertest';
import {
  FakeMail,
  closeAll,
  refreshCookie,
  resetDatabase,
  tokenFrom,
  useTestEnv,
} from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);

describe('team and settings (e2e)', () => {
  let app: INestApplication;
  let owner: Sequelize;
  let mail: FakeMail;
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    owner = await resetDatabase();
    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const { MailService } = await import('../src/modules/mail/mail.service.js');
    mail = new FakeMail();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailService)
      .useValue(mail)
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(() => closeAll(app, owner));

  /** A new company with a verified, signed-in owner. */
  async function company(name = `Company ${uniq()}`) {
    const email = `owner-${uniq()}@test.invalid`;
    await http()
      .post('/auth/signup')
      .send({ fullName: 'Owner One', email, password: PASSWORD, companyName: name, locale: 'en' })
      .expect(201);
    await http()
      .post('/auth/verify-email')
      .send({ token: tokenFrom(mail.last('verify', email)?.url) })
      .expect(204);
    const login = await http().post('/auth/login').send({ email, password: PASSWORD }).expect(200);
    return {
      email,
      token: login.body.accessToken as string,
      tenantId: login.body.tenant.id as string,
    };
  }

  /** Invites `role` to `email` and has them join as a brand-new person. Returns their session. */
  async function join(ownerToken: string, role: string, email = `${role}-${uniq()}@test.invalid`) {
    await http().post('/team/invitations').set(as(ownerToken)).send({ email, role }).expect(201);
    const token = tokenFrom(mail.last('invite', email)?.url);
    const res = await http()
      .post('/invitations/register')
      .send({ token, fullName: `New ${role}`, password: PASSWORD, locale: 'en' })
      .expect(200);
    return {
      email,
      token: res.body.accessToken as string,
      cookie: refreshCookie(res),
      role: res.body.role as string,
    };
  }

  const memberIdOf = async (ownerToken: string, email: string) => {
    const res = await http()
      .get(`/team/members?q=${encodeURIComponent(email)}`)
      .set(as(ownerToken))
      .expect(200);
    return res.body.items[0].id as string;
  };

  describe('invitations', () => {
    it('lets an invited stranger create an account and join with the invited role', async () => {
      const a = await company();
      const email = `dina-${uniq()}@test.invalid`;
      await http()
        .post('/team/invitations')
        .set(as(a.token))
        .send({ email, role: 'editor' })
        .expect(201);
      expect(mail.last('invite', email)).toMatchObject({ locale: 'en' });
      const token = tokenFrom(mail.last('invite', email)?.url);

      const preview = await http().get(`/invitations/preview?token=${token}`).expect(200);
      expect(preview.body).toMatchObject({ email, role: 'editor', accountExists: false });

      const res = await http()
        .post('/invitations/register')
        .send({ token, fullName: 'Dina Samir', password: PASSWORD, locale: 'ar' })
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'authenticated',
        role: 'editor',
        tenant: { id: a.tenantId },
      });
      expect(refreshCookie(res)).toBeTruthy();
      await http().get('/auth/me').set(as(res.body.accessToken)).expect(200);
    });

    it('works once: the link is dead after use', async () => {
      const a = await company();
      const email = `once-${uniq()}@test.invalid`;
      await http()
        .post('/team/invitations')
        .set(as(a.token))
        .send({ email, role: 'editor' })
        .expect(201);
      const token = tokenFrom(mail.last('invite', email)?.url);
      await http()
        .post('/invitations/register')
        .send({ token, fullName: 'Once Only', password: PASSWORD })
        .expect(200);
      const again = await http()
        .post('/invitations/register')
        .send({ token, fullName: 'Once Only', password: PASSWORD })
        .expect(400);
      expect(again.body.code).toBe('INVALID_INVITATION');
      await http().get(`/invitations/preview?token=${token}`).expect(400);
    });

    it('answers the same for a made-up token', async () => {
      const res = await http()
        .get(`/invitations/preview?token=${'x'.repeat(43)}`)
        .expect(400);
      expect(res.body.code).toBe('INVALID_INVITATION');
    });

    it('lets an existing user accept while signed in, and only with the invited address', async () => {
      const a = await company();
      const b = await company();
      await http()
        .post('/team/invitations')
        .set(as(a.token))
        .send({ email: b.email, role: 'editor' })
        .expect(201);
      const token = tokenFrom(mail.last('invite', b.email)?.url);

      const preview = await http().get(`/invitations/preview?token=${token}`).expect(200);
      expect(preview.body.accountExists).toBe(true);
      const reg = await http()
        .post('/invitations/register')
        .send({ token, fullName: 'Taken', password: PASSWORD })
        .expect(409);
      expect(reg.body.code).toBe('ACCOUNT_EXISTS');

      const stranger = await company();
      const wrong = await http()
        .post('/invitations/accept')
        .set(as(stranger.token))
        .send({ token })
        .expect(403);
      expect(wrong.body.code).toBe('EMAIL_MISMATCH');

      await http().post('/invitations/accept').set(as(b.token)).send({ token }).expect(200);
      const me = await http().get('/auth/me').set(as(b.token)).expect(200);
      expect(me.body.tenants).toHaveLength(2);
    });

    it('re-inviting replaces the open invitation; resend rotates the link; revoke kills it', async () => {
      const a = await company();
      const email = `again-${uniq()}@test.invalid`;
      await http()
        .post('/team/invitations')
        .set(as(a.token))
        .send({ email, role: 'editor' })
        .expect(201);
      const first = tokenFrom(mail.last('invite', email)?.url);
      await http()
        .post('/team/invitations')
        .set(as(a.token))
        .send({ email, role: 'editor' })
        .expect(201);
      const second = tokenFrom(mail.last('invite', email)?.url);
      await http().get(`/invitations/preview?token=${first}`).expect(400);
      await http().get(`/invitations/preview?token=${second}`).expect(200);

      const list = await http()
        .get('/team/invitations?status=pending')
        .set(as(a.token))
        .expect(200);
      expect(list.body.items).toHaveLength(1);
      const id = list.body.items[0].id as string;

      await http().post(`/team/invitations/${id}/resend`).set(as(a.token)).expect(200);
      const third = tokenFrom(mail.last('invite', email)?.url);
      await http().get(`/invitations/preview?token=${second}`).expect(400);
      await http().get(`/invitations/preview?token=${third}`).expect(200);

      await http().delete(`/team/invitations/${id}`).set(as(a.token)).expect(204);
      await http().get(`/invitations/preview?token=${third}`).expect(400);
      await http().delete(`/team/invitations/${id}`).set(as(a.token)).expect(404);
      const revoked = await http()
        .get('/team/invitations?status=revoked')
        .set(as(a.token))
        .expect(200);
      expect(revoked.body.items.length).toBeGreaterThanOrEqual(2);
    });

    it('refuses to invite someone who is already a member', async () => {
      const a = await company();
      const res = await http()
        .post('/team/invitations')
        .set(as(a.token))
        .send({ email: a.email, role: 'editor' })
        .expect(409);
      expect(res.body.code).toBe('ALREADY_MEMBER');
    });

    it('treats an expired invitation as invalid', async () => {
      const a = await company();
      const email = `late-${uniq()}@test.invalid`;
      await http()
        .post('/team/invitations')
        .set(as(a.token))
        .send({ email, role: 'editor' })
        .expect(201);
      await owner.query(
        `UPDATE invitations SET expires_at = now() - interval '1 minute' WHERE email = :email`,
        { replacements: { email } },
      );
      await http()
        .get(`/invitations/preview?token=${tokenFrom(mail.last('invite', email)?.url)}`)
        .expect(400);
      const expired = await http()
        .get('/team/invitations?status=expired')
        .set(as(a.token))
        .expect(200);
      expect(expired.body.items).toHaveLength(1);
    });
  });

  describe('members', () => {
    it('lists only this company, paginated, searchable and filterable', async () => {
      const a = await company();
      const b = await company();
      await join(a.token, 'editor');
      await join(a.token, 'admin');
      await join(b.token, 'editor');

      const all = await http().get('/team/members').set(as(a.token)).expect(200);
      expect(all.body.meta).toMatchObject({ total: 3, page: 1, hasMore: false });

      const paged = await http()
        .get('/team/members?limit=2&sort=email')
        .set(as(a.token))
        .expect(200);
      expect(paged.body.items).toHaveLength(2);
      expect(paged.body.meta).toMatchObject({ total: 3, totalPages: 2, hasMore: true });
      const page2 = await http()
        .get('/team/members?limit=2&page=2&sort=email')
        .set(as(a.token))
        .expect(200);
      expect(page2.body.items).toHaveLength(1);

      const byRole = await http().get('/team/members?role=admin').set(as(a.token)).expect(200);
      expect(byRole.body.items.map((m: { role: string }) => m.role)).toEqual(['admin']);
      const search = await http().get('/team/members?q=EDITOR').set(as(a.token)).expect(200);
      expect(search.body.items).toHaveLength(1);

      const emails = all.body.items.map((m: { email: string }) => m.email);
      expect(emails).not.toContain(b.email);
    });

    it('rejects unknown sort keys and oversized pages', async () => {
      const a = await company();
      await http().get('/team/members?sort=password_hash').set(as(a.token)).expect(400);
      await http().get('/team/members?limit=500').set(as(a.token)).expect(400);
    });

    it('does not let a team invitation grant the customer role', async () => {
      const a = await company();
      await http()
        .post('/team/invitations')
        .set(as(a.token))
        .send({ email: 'c@test.invalid', role: 'customer' })
        .expect(400);
    });

    it('is closed to roles that cannot manage the team', async () => {
      const a = await company();
      const dispatcher = await join(a.token, 'editor');
      await http().get('/team/members').set(as(dispatcher.token)).expect(403);
      await http().get('/team/invitations').set(as(dispatcher.token)).expect(403);
      await http()
        .post('/team/invitations')
        .set(as(dispatcher.token))
        .send({ email: 'x@test.invalid', role: 'editor' })
        .expect(403);
      await http().get('/team/members').expect(401);
    });

    it('follows the role hierarchy', async () => {
      const a = await company();
      const dispatcher = await join(a.token, 'editor');
      const dId = await memberIdOf(a.token, dispatcher.email);

      // Owner promotes to admin; the admin can then manage staff but not admins or the owner.
      const promoted = await http()
        .patch(`/team/members/${dId}`)
        .set(as(a.token))
        .send({ role: 'admin' })
        .expect(200);
      expect(promoted.body.role).toBe('admin');
      const second = await join(a.token, 'admin');
      const secondId = await memberIdOf(a.token, second.email);
      const staff = await join(a.token, 'editor');
      const staffId = await memberIdOf(a.token, staff.email);

      const ownerId = await memberIdOf(a.token, a.email);
      const adminToken = dispatcher.token;
      expect(
        (
          await http()
            .patch(`/team/members/${ownerId}`)
            .set(as(adminToken))
            .send({ role: 'editor' })
            .expect(403)
        ).body.code,
      ).toBe('CANNOT_MODIFY_MEMBER');
      expect(
        (
          await http()
            .patch(`/team/members/${secondId}`)
            .set(as(adminToken))
            .send({ role: 'editor' })
            .expect(403)
        ).body.code,
      ).toBe('CANNOT_MODIFY_MEMBER');
      expect(
        (
          await http()
            .patch(`/team/members/${staffId}`)
            .set(as(adminToken))
            .send({ role: 'admin' })
            .expect(403)
        ).body.code,
      ).toBe('CANNOT_GRANT_ROLE');
      await http()
        .patch(`/team/members/${staffId}`)
        .set(as(adminToken))
        .send({ role: 'editor' })
        .expect(200);
      expect(
        (
          await http()
            .post('/team/invitations')
            .set(as(adminToken))
            .send({ email: 'n@test.invalid', role: 'admin' })
            .expect(403)
        ).body.code,
      ).toBe('CANNOT_GRANT_ROLE');
    });

    it('stops anyone from changing themselves or the owner', async () => {
      const a = await company();
      const ownerId = await memberIdOf(a.token, a.email);
      expect(
        (
          await http()
            .patch(`/team/members/${ownerId}`)
            .set(as(a.token))
            .send({ status: 'suspended' })
            .expect(403)
        ).body.code,
      ).toBe('CANNOT_MODIFY_SELF');
      expect(
        (await http().delete(`/team/members/${ownerId}`).set(as(a.token)).expect(403)).body.code,
      ).toBe('CANNOT_MODIFY_SELF');
    });

    it('cuts off a suspended member at once and lets them back when reactivated', async () => {
      const a = await company();
      const dispatcher = await join(a.token, 'editor');
      const id = await memberIdOf(a.token, dispatcher.email);
      await http().get('/auth/me').set(as(dispatcher.token)).expect(200);

      await http()
        .patch(`/team/members/${id}`)
        .set(as(a.token))
        .send({ status: 'suspended' })
        .expect(200);
      await http().get('/auth/me').set(as(dispatcher.token)).expect(401);
      await http().post('/auth/refresh').set('Cookie', dispatcher.cookie!).expect(401);
      const login = await http()
        .post('/auth/login')
        .send({ email: dispatcher.email, password: PASSWORD })
        .expect(403);
      expect(login.body.code).toBe('NO_ACTIVE_MEMBERSHIP');

      await http()
        .patch(`/team/members/${id}`)
        .set(as(a.token))
        .send({ status: 'active' })
        .expect(200);
      await http()
        .post('/auth/login')
        .send({ email: dispatcher.email, password: PASSWORD })
        .expect(200);
    });

    it('removes a member and ends their access', async () => {
      const a = await company();
      const courier = await join(a.token, 'editor');
      const id = await memberIdOf(a.token, courier.email);
      await http().delete(`/team/members/${id}`).set(as(a.token)).expect(204);
      await http().get('/auth/me').set(as(courier.token)).expect(401);
      const list = await http().get('/team/members').set(as(a.token)).expect(200);
      expect(list.body.meta.total).toBe(1);
      await http().delete(`/team/members/${id}`).set(as(a.token)).expect(404);
    });

    it("cannot touch another company's members", async () => {
      const a = await company();
      const b = await company();
      const viewer = await join(b.token, 'editor');
      const foreignId = await memberIdOf(b.token, viewer.email);
      await http()
        .patch(`/team/members/${foreignId}`)
        .set(as(a.token))
        .send({ role: 'admin' })
        .expect(404);
      await http().delete(`/team/members/${foreignId}`).set(as(a.token)).expect(404);
    });

    it('writes role and status changes to the audit log', async () => {
      const a = await company();
      const staff = await join(a.token, 'editor');
      const id = await memberIdOf(a.token, staff.email);
      await http()
        .patch(`/team/members/${id}`)
        .set(as(a.token))
        .send({ role: 'admin' })
        .expect(200);
      await http()
        .patch(`/team/members/${id}`)
        .set(as(a.token))
        .send({ status: 'suspended' })
        .expect(200);
      const rows = await owner.query<{ action: string }>(
        `SELECT action FROM audit_logs WHERE tenant_id = :t ORDER BY id`,
        {
          replacements: { t: a.tenantId },
          type: QueryTypes.SELECT,
        },
      );
      const actions = rows.map((r) => r.action);
      expect(actions).toEqual(
        expect.arrayContaining([
          'invitation.created',
          'invitation.accepted',
          'member.role_changed',
          'member.suspended',
        ]),
      );
    });
  });

  describe('settings', () => {
    it('lets any member read, and owner/admin change, the company settings', async () => {
      const a = await company('Nile Bridge');
      const dispatcher = await join(a.token, 'editor');

      const read = await http().get('/settings').set(as(dispatcher.token)).expect(200);
      expect(read.body).toMatchObject({ name: 'Nile Bridge', baseCurrency: 'EGP' });

      await http()
        .patch('/settings')
        .set(as(dispatcher.token))
        .send({ name: 'Hijack' })
        .expect(403);
      const updated = await http()
        .patch('/settings')
        .set(as(a.token))
        .send({ name: 'Nile Bridge Cargo', baseCurrency: 'TRY' })
        .expect(200);
      expect(updated.body).toMatchObject({ name: 'Nile Bridge Cargo', baseCurrency: 'TRY' });
      expect((await http().get('/settings').set(as(a.token)).expect(200)).body.baseCurrency).toBe(
        'TRY',
      );
    });

    it('rejects unsupported currencies and empty updates', async () => {
      const a = await company();
      await http().patch('/settings').set(as(a.token)).send({ baseCurrency: 'XYZ' }).expect(400);
      await http().patch('/settings').set(as(a.token)).send({ baseCurrency: 'usd' }).expect(400);
      await http().patch('/settings').set(as(a.token)).send({}).expect(400);
    });

    it("changes only the caller's own company", async () => {
      const a = await company('Alpha');
      const b = await company('Beta');
      await http().patch('/settings').set(as(a.token)).send({ baseCurrency: 'USD' }).expect(200);
      expect((await http().get('/settings').set(as(b.token)).expect(200)).body).toMatchObject({
        name: 'Beta',
        baseCurrency: 'EGP',
      });
    });
  });
});
