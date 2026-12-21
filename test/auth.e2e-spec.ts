import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { Sequelize } from 'sequelize-typescript';
import { QueryTypes } from 'sequelize';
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

describe('auth (e2e)', () => {
  let app: INestApplication;
  let owner: Sequelize;
  let mail: FakeMail;
  const http = () => request(app.getHttpServer());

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

  /** Signs up a new company + owner and verifies the email. */
  async function registered(over: { email?: string; locale?: string; companyName?: string } = {}) {
    const id = uniq();
    const email = over.email ?? `owner-${id}@test.invalid`;
    await http()
      .post('/auth/signup')
      .send({
        fullName: 'Test Owner',
        email,
        password: PASSWORD,
        companyName: over.companyName ?? `Company ${id}`,
        locale: over.locale ?? 'en',
      })
      .expect(201);
    await http()
      .post('/auth/verify-email')
      .send({ token: tokenFrom(mail.last('verify', email)?.url) })
      .expect(204);
    const [row] = await owner.query<{ tenant_id: string }>(
      `SELECT m.tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = :email`,
      { replacements: { email }, type: QueryTypes.SELECT },
    );
    return { email, tenantId: row.tenant_id };
  }

  const login = (email: string, password = PASSWORD) =>
    http().post('/auth/login').send({ email, password });

  describe('signup', () => {
    it('creates the account, requires verification, and emails a link in the user locale', async () => {
      const id = uniq();
      const email = `a-${id}@test.invalid`;
      const res = await http()
        .post('/auth/signup')
        .send({
          fullName: 'Ayşe Yılmaz',
          email: email.toUpperCase(),
          password: PASSWORD,
          companyName: 'Acme',
          locale: 'tr',
        })
        .expect(201);
      expect(res.body).toEqual({ status: 'verification_required' });
      expect(mail.last('verify', email)).toMatchObject({ locale: 'tr' }); // email is normalised to lowercase

      const unverified = await login(email).expect(403);
      expect(unverified.body.code).toBe('EMAIL_NOT_VERIFIED');
    });

    it('rejects a duplicate email', async () => {
      const { email } = await registered();
      const dup = await http()
        .post('/auth/signup')
        .send({ fullName: 'X Y', email, password: PASSWORD, companyName: 'Other' })
        .expect(409);
      expect(dup.body.code).toBe('EMAIL_TAKEN');
    });

    it('lets two companies share the same name (the handle is generated, not chosen)', async () => {
      const a = await registered({ companyName: 'Acme Freight' });
      const b = await registered({ companyName: 'Acme Freight' });
      expect(a.tenantId).not.toBe(b.tenantId);
      await registered({ companyName: 'شركة الشحن' }); // non-latin name works too
    });

    it('does not accept a client-supplied tenant handle', async () => {
      const email = `h-${uniq()}@test.invalid`;
      await http()
        .post('/auth/signup')
        .send({
          fullName: 'X Y',
          email,
          password: PASSWORD,
          companyName: 'Co',
          tenantSlug: 'admin',
        })
        .expect(201);
      const [row] = await owner.query<{ slug: string }>(
        `SELECT t.slug FROM tenants t JOIN memberships m ON m.tenant_id = t.id JOIN users u ON u.id = m.user_id WHERE u.email = :email`,
        { replacements: { email }, type: QueryTypes.SELECT },
      );
      expect(row.slug).toMatch(/^co-[0-9a-f]{8}$/);
    });

    it.each([
      ['short password', { password: 'short' }],
      ['password over 72 bytes', { password: 'ع'.repeat(40) }], // 40 chars but 80 bytes
      ['company name too short', { companyName: 'x' }],
      ['bad email', { email: 'nope' }],
    ])('validates input: %s', async (_name, patch) => {
      const body = {
        fullName: 'X Y',
        email: `v-${uniq()}@test.invalid`,
        password: PASSWORD,
        companyName: 'Co',
        ...patch,
      };
      await http().post('/auth/signup').send(body).expect(400);
    });
  });

  describe('email verification', () => {
    it('a link works once only', async () => {
      const id = uniq();
      const email = `ver-${id}@test.invalid`;
      await http()
        .post('/auth/signup')
        .send({ fullName: 'V V', email, password: PASSWORD, companyName: 'Co' })
        .expect(201);
      const token = tokenFrom(mail.last('verify', email)?.url);
      await http().post('/auth/verify-email').send({ token }).expect(204);
      const again = await http().post('/auth/verify-email').send({ token }).expect(400);
      expect(again.body.code).toBe('INVALID_TOKEN');
    });

    it('resend invalidates the older link', async () => {
      const id = uniq();
      const email = `res-${id}@test.invalid`;
      await http()
        .post('/auth/signup')
        .send({ fullName: 'R R', email, password: PASSWORD, companyName: 'Co' })
        .expect(201);
      const first = tokenFrom(mail.last('verify', email)?.url);
      await http().post('/auth/resend-verification').send({ email }).expect(202);
      await vi.waitFor(() => expect(tokenFrom(mail.last('verify', email)?.url)).not.toBe(first));
      await http().post('/auth/verify-email').send({ token: first }).expect(400);
      await http()
        .post('/auth/verify-email')
        .send({ token: tokenFrom(mail.last('verify', email)?.url) })
        .expect(204);
    });

    it('resend for an unknown address answers the same and sends nothing', async () => {
      const email = `ghost-${uniq()}@test.invalid`;
      await http().post('/auth/resend-verification').send({ email }).expect(202);
      await new Promise((r) => setTimeout(r, 150));
      expect(mail.last('verify', email)).toBeUndefined();
    });
  });

  describe('login, session and refresh', () => {
    it('logs in with a verified account, sets an httpOnly refresh cookie, and /me works', async () => {
      const { email, tenantId } = await registered();
      const res = await login(email).expect(200);
      expect(res.body).toMatchObject({
        status: 'authenticated',
        role: 'owner',
        tenant: { id: tenantId },
        user: { email },
      });
      expect(res.body.tenant).not.toHaveProperty('slug');
      expect(res.body).not.toHaveProperty('refreshToken');
      const setCookie = (res.headers['set-cookie'] as unknown as string[]).join(';');
      expect(setCookie).toMatch(/rt=/);
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=Lax/i);

      const me = await http()
        .get('/auth/me')
        .set('Authorization', `Bearer ${res.body.accessToken}`)
        .expect(200);
      expect(me.body).toMatchObject({
        role: 'owner',
        tenant: { id: tenantId },
        tenants: [{ id: tenantId, role: 'owner' }],
      });
    });

    it('answers a wrong password and an unknown email identically', async () => {
      const { email } = await registered();
      const wrong = await login(email, 'not the password').expect(401);
      const unknown = await login(`nobody-${uniq()}@test.invalid`).expect(401);
      expect(wrong.body).toEqual(unknown.body);
      expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
    });

    it('rejects missing, malformed and wrong-type bearer tokens', async () => {
      await http().get('/auth/me').expect(401);
      await http().get('/auth/me').set('Authorization', 'Bearer garbage').expect(401);

      // A tenant-selection token is signed with the same secret but must NOT work as an access token.
      const { JwtService } = await import('@nestjs/jwt');
      const jwt = app.get(JwtService);
      const selection = await jwt.signAsync(
        { sub: randomUUID(), typ: 'tenant_select' },
        { expiresIn: 60 },
      );
      await http().get('/auth/me').set('Authorization', `Bearer ${selection}`).expect(401);
    });

    it('rotates the refresh token, and a replayed old one revokes the whole session', async () => {
      const { email } = await registered();
      const first = refreshCookie(await login(email).expect(200))!;

      const rotated = await http().post('/auth/refresh').set('Cookie', first).expect(200);
      const second = refreshCookie(rotated)!;
      expect(second).not.toBe(first);
      expect(rotated.body.accessToken).toBeTruthy();

      await new Promise((r) => setTimeout(r, 10_100)); // outside the concurrent-request grace window
      const replay = await http().post('/auth/refresh').set('Cookie', first).expect(401);
      expect(replay.body.code).toBe('INVALID_REFRESH_TOKEN');
      // Theft assumed: the legitimate newer token is dead too.
      await http().post('/auth/refresh').set('Cookie', second).expect(401);

      const rows = await owner.query<{ action: string }>(
        `SELECT action FROM audit_logs WHERE action = 'token.refresh_reuse_detected'`,
        { type: QueryTypes.SELECT },
      );
      expect(rows.length).toBeGreaterThan(0);
    }, 20_000);

    it('treats a near-simultaneous double refresh as a race, not theft', async () => {
      const { email } = await registered();
      const cookie = refreshCookie(await login(email).expect(200))!;
      const [a, b] = await Promise.all([
        http().post('/auth/refresh').set('Cookie', cookie),
        http().post('/auth/refresh').set('Cookie', cookie),
      ]);
      expect([a.status, b.status].sort((x, y) => x - y)).toEqual([200, 401]);
      const [winner_, loser] = a.status === 200 ? [a, b] : [b, a];
      expect(loser.body.code).toBe('REFRESH_RACE');
      expect(loser.headers['set-cookie']).toBeUndefined(); // must not clear the winner's fresh cookie
      const winner = refreshCookie(winner_)!;
      await http().post('/auth/refresh').set('Cookie', winner).expect(200); // session survived
    });

    it('refresh without a cookie is 401', async () => {
      await http().post('/auth/refresh').expect(401);
    });

    it('logout ends the session and clears the cookie', async () => {
      const { email } = await registered();
      const cookie = refreshCookie(await login(email).expect(200))!;
      const out = await http().post('/auth/logout').set('Cookie', cookie).expect(204);
      expect((out.headers['set-cookie'] as unknown as string[]).join(';')).toMatch(/rt=;/);
      await http().post('/auth/refresh').set('Cookie', cookie).expect(401);
    });

    it('logout-all ends every session of the user', async () => {
      const { email } = await registered();
      const a = await login(email).expect(200);
      const b = await login(email).expect(200);
      await http()
        .post('/auth/logout-all')
        .set('Authorization', `Bearer ${a.body.accessToken}`)
        .expect(204);
      await http().post('/auth/refresh').set('Cookie', refreshCookie(a)!).expect(401);
      await http().post('/auth/refresh').set('Cookie', refreshCookie(b)!).expect(401);
    });

    describe('access tokens end with their session', () => {
      const me = (token: string) => http().get('/auth/me').set('Authorization', `Bearer ${token}`);

      it('logout kills the access token at once, even after it was cached', async () => {
        const { email } = await registered();
        const res = await login(email).expect(200);
        await me(res.body.accessToken).expect(200);
        await me(res.body.accessToken).expect(200); // served from the cache
        await http().post('/auth/logout').set('Cookie', refreshCookie(res)!).expect(204);
        await me(res.body.accessToken).expect(401);
      });

      it('logout-all kills the access tokens of every device', async () => {
        const { email } = await registered();
        const a = await login(email).expect(200);
        const b = await login(email).expect(200);
        await me(a.body.accessToken).expect(200);
        await me(b.body.accessToken).expect(200);
        await http()
          .post('/auth/logout-all')
          .set('Authorization', `Bearer ${a.body.accessToken}`)
          .expect(204);
        await me(a.body.accessToken).expect(401);
        await me(b.body.accessToken).expect(401);
      });

      it('a password reset kills the access tokens of every device', async () => {
        const { email } = await registered();
        const res = await login(email).expect(200);
        await me(res.body.accessToken).expect(200);
        await http().post('/auth/forgot-password').send({ email }).expect(202);
        await vi.waitFor(() => expect(mail.last('reset', email)).toBeDefined());
        await http()
          .post('/auth/reset-password')
          .send({
            token: tokenFrom(mail.last('reset', email)?.url),
            password: 'another long passphrase',
          })
          .expect(204);
        await me(res.body.accessToken).expect(401);
      });
    });

    it('records login success and failure in the audit log', async () => {
      const { email } = await registered();
      await login(email, 'bad password here').expect(401);
      await login(email).expect(200);
      const rows = await owner.query<{ action: string }>(
        `SELECT a.action FROM audit_logs a JOIN users u ON u.id = a.actor_user_id WHERE u.email = :email`,
        { replacements: { email }, type: QueryTypes.SELECT },
      );
      const actions = rows.map((r) => r.action);
      expect(actions).toEqual(expect.arrayContaining(['signup', 'login.failed', 'login.success']));
    });
  });

  describe('multiple tenants', () => {
    async function userInTwoTenants() {
      const a = await registered();
      const b = await registered();
      await owner.query(
        `INSERT INTO memberships (user_id, tenant_id, role) SELECT u.id, :tenantB, 'editor' FROM users u WHERE u.email = :email`,
        { replacements: { email: a.email, tenantB: b.tenantId } },
      );
      return { email: a.email, tenantA: a.tenantId, tenantB: b.tenantId };
    }

    /** Password login followed by choosing a tenant, as the UI does for multi-tenant users. */
    async function loginInto(email: string, tenantId: string) {
      const first = await login(email).expect(200);
      return http()
        .post('/auth/select-tenant')
        .send({ selectionToken: first.body.selectionToken, tenantId })
        .expect(200);
    }

    it('asks which tenant, then signs in to the chosen one with that tenant role', async () => {
      const { email, tenantA, tenantB } = await userInTwoTenants();
      const first = await login(email).expect(200);
      expect(first.body.status).toBe('select_tenant');
      expect(first.body.tenants.map((t: { id: string }) => t.id).sort()).toEqual(
        [tenantA, tenantB].sort(),
      );
      expect(first.body.tenants[0]).not.toHaveProperty('slug');
      expect(refreshCookie(first)).toBeUndefined(); // no session yet

      const chosen = await http()
        .post('/auth/select-tenant')
        .send({ selectionToken: first.body.selectionToken, tenantId: tenantB })
        .expect(200);
      expect(chosen.body).toMatchObject({
        status: 'authenticated',
        role: 'editor',
        tenant: { id: tenantB },
      });
      expect(refreshCookie(chosen)).toBeDefined();
    });

    it('refuses a tenant the user does not belong to, even with a valid selection token', async () => {
      const { email } = await userInTwoTenants();
      const stranger = await registered();
      const first = await login(email).expect(200);
      const denied = await http()
        .post('/auth/select-tenant')
        .send({ selectionToken: first.body.selectionToken, tenantId: stranger.tenantId })
        .expect(403);
      expect(denied.body.code).toBe('NOT_A_MEMBER');
    });

    it('rejects a forged selection token', async () => {
      const { tenantA } = await userInTwoTenants();
      const res = await http()
        .post('/auth/select-tenant')
        .send({ selectionToken: 'x'.repeat(40), tenantId: tenantA })
        .expect(401);
      expect(res.body.code).toBe('INVALID_SELECTION_TOKEN');
    });

    it('switch-tenant ends the old session and starts one in the other tenant', async () => {
      const { email, tenantA, tenantB } = await userInTwoTenants();
      const inA = await loginInto(email, tenantA);
      const switched = await http()
        .post('/auth/switch-tenant')
        .set('Authorization', `Bearer ${inA.body.accessToken}`)
        .send({ tenantId: tenantB })
        .expect(200);
      expect(switched.body).toMatchObject({ tenant: { id: tenantB }, role: 'editor' });
      await http().post('/auth/refresh').set('Cookie', refreshCookie(inA)!).expect(401);
    });

    it('switch-tenant to a tenant the user is not in is refused', async () => {
      const { email, tenantA } = await userInTwoTenants();
      const stranger = await registered();
      const inA = await loginInto(email, tenantA);
      await http()
        .post('/auth/switch-tenant')
        .set('Authorization', `Bearer ${inA.body.accessToken}`)
        .send({ tenantId: stranger.tenantId })
        .expect(403);
    });

    it('a suspended membership loses access immediately, even with a valid token', async () => {
      const { email, tenantId } = await registered();
      const res = await login(email).expect(200);
      await owner.query(`UPDATE memberships SET status = 'suspended' WHERE tenant_id = :tenantId`, {
        replacements: { tenantId },
      });
      await http()
        .get('/auth/me')
        .set('Authorization', `Bearer ${res.body.accessToken}`)
        .expect(401);
      await http().post('/auth/refresh').set('Cookie', refreshCookie(res)!).expect(401);
    });
  });

  describe('forgot and reset password', () => {
    it('answers the same for unknown emails and sends nothing', async () => {
      const email = `ghost-${uniq()}@test.invalid`;
      const res = await http().post('/auth/forgot-password').send({ email }).expect(202);
      expect(res.body).toEqual({});
      await new Promise((r) => setTimeout(r, 150));
      expect(mail.last('reset', email)).toBeUndefined();
    });

    it('resets the password, signs out every device, notifies, and the link works once', async () => {
      const { email } = await registered({ locale: 'ar' });
      const cookie = refreshCookie(await login(email).expect(200))!;

      await http().post('/auth/forgot-password').send({ email }).expect(202);
      await vi.waitFor(() => expect(mail.last('reset', email)).toBeDefined());
      expect(mail.last('reset', email)?.locale).toBe('ar');
      const token = tokenFrom(mail.last('reset', email)?.url);

      const NEW = 'a brand new passphrase';
      await http().post('/auth/reset-password').send({ token, password: NEW }).expect(204);
      await vi.waitFor(() => expect(mail.last('changed', email)).toBeDefined());

      await login(email, PASSWORD).expect(401); // old password dead
      await login(email, NEW).expect(200);
      await http().post('/auth/refresh').set('Cookie', cookie).expect(401); // old session dead

      const again = await http()
        .post('/auth/reset-password')
        .send({ token, password: 'yet another passphrase' })
        .expect(400);
      expect(again.body.code).toBe('INVALID_TOKEN');
    });

    it('a newer reset link invalidates the older one', async () => {
      const { email } = await registered();
      await http().post('/auth/forgot-password').send({ email }).expect(202);
      await vi.waitFor(() => expect(mail.last('reset', email)).toBeDefined());
      const older = tokenFrom(mail.last('reset', email)?.url);
      await http().post('/auth/forgot-password').send({ email }).expect(202);
      await vi.waitFor(() => expect(tokenFrom(mail.last('reset', email)?.url)).not.toBe(older));
      await http()
        .post('/auth/reset-password')
        .send({ token: older, password: 'whatever passphrase' })
        .expect(400);
    });

    it('rejects weak passwords and garbage tokens', async () => {
      await http()
        .post('/auth/reset-password')
        .send({ token: 'x'.repeat(43), password: 'short' })
        .expect(400);
      const res = await http()
        .post('/auth/reset-password')
        .send({ token: 'x'.repeat(43), password: 'long enough password' })
        .expect(400);
      expect(res.body.code).toBe('INVALID_TOKEN');
    });
  });

  it('stores no plaintext secrets in the database', async () => {
    const { email } = await registered();
    const res = await login(email).expect(200);
    const raw = refreshCookie(res)!.split('=')[1];
    const [pwRow] = await owner.query<{ password_hash: string }>(
      `SELECT password_hash FROM users WHERE email = :email`,
      { replacements: { email }, type: QueryTypes.SELECT },
    );
    expect(pwRow.password_hash).toMatch(/^\$2[aby]\$/); // bcrypt
    const found = await owner.query(`SELECT 1 FROM refresh_tokens WHERE token_hash = :raw`, {
      replacements: { raw },
      type: QueryTypes.SELECT,
    });
    expect(found).toHaveLength(0); // only the SHA-256 is stored, never the raw token
  });

  it('GET /health is public', async () => {
    await http().get('/health').expect(200);
  });
});
