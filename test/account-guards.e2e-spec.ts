import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { QueryTypes } from 'sequelize';
import type { Sequelize } from 'sequelize-typescript';
import request from 'supertest';
import { FakeMail, closeAll, resetDatabase, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const ATTACKER_PASSWORD = 'attacker chosen password';
const VICTIM_PASSWORD = 'victim chosen password';
const OWNER_PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);

describe('account takeover guards (e2e)', () => {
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

  const signup = (email: string, password: string, companyName = `Co ${uniq()}`) =>
    http()
      .post('/auth/signup')
      .send({ fullName: 'Someone', email, password, companyName, locale: 'en' })
      .expect(201);

  async function verifiedCompany() {
    const email = `owner-${uniq()}@test.invalid`;
    await signup(email, OWNER_PASSWORD);
    await http()
      .post('/auth/verify-email')
      .send({ token: tokenFrom(mail.last('verify', email)?.url) })
      .expect(204);
    const login = await http()
      .post('/auth/login')
      .send({ email, password: OWNER_PASSWORD })
      .expect(200);
    return { token: login.body.accessToken as string };
  }

  describe('invitation over an unverified account', () => {
    it('replaces the squatter password, so only the invitee can sign in', async () => {
      const victim = `victim-${uniq()}@test.invalid`;
      await signup(victim, ATTACKER_PASSWORD); // squatter registers the victim's address
      const company = await verifiedCompany();
      await http()
        .post('/team/invitations')
        .set(as(company.token))
        .send({ email: victim, role: 'editor' })
        .expect(201);
      const token = tokenFrom(mail.last('invite', victim)?.url);

      const preview = await http().get(`/invitations/preview?token=${token}`).expect(200);
      expect(preview.body.accountExists).toBe(false); // the invitee sees the "create account" form

      await http()
        .post('/invitations/register')
        .send({ token, fullName: 'Real Victim', password: VICTIM_PASSWORD, locale: 'en' })
        .expect(200);

      await http()
        .post('/auth/login')
        .send({ email: victim, password: ATTACKER_PASSWORD })
        .expect(401);
      const ok = await http()
        .post('/auth/login')
        .send({ email: victim, password: VICTIM_PASSWORD })
        .expect(200);
      expect(ok.body.user.fullName).toBe('Real Victim');
    });

    it('invalidates the squatter verification link', async () => {
      const victim = `victim-${uniq()}@test.invalid`;
      await signup(victim, ATTACKER_PASSWORD);
      const squatterLink = tokenFrom(mail.last('verify', victim)?.url);
      const company = await verifiedCompany();
      await http()
        .post('/team/invitations')
        .set(as(company.token))
        .send({ email: victim, role: 'editor' })
        .expect(201);
      await http()
        .post('/invitations/register')
        .send({
          token: tokenFrom(mail.last('invite', victim)?.url),
          fullName: 'Real Victim',
          password: VICTIM_PASSWORD,
          locale: 'en',
        })
        .expect(200);
      await http().post('/auth/verify-email').send({ token: squatterLink }).expect(400);
    });

    it('still refuses to touch a verified account', async () => {
      const company = await verifiedCompany();
      const other = await verifiedCompany();
      const email = `member-${uniq()}@test.invalid`;
      await signup(email, OWNER_PASSWORD);
      await http()
        .post('/auth/verify-email')
        .send({ token: tokenFrom(mail.last('verify', email)?.url) })
        .expect(204);
      await http()
        .post('/team/invitations')
        .set(as(company.token))
        .send({ email, role: 'editor' })
        .expect(201);
      const token = tokenFrom(mail.last('invite', email)?.url);
      const res = await http()
        .post('/invitations/register')
        .send({ token, fullName: 'Hijack', password: ATTACKER_PASSWORD, locale: 'en' })
        .expect(409);
      expect(res.body.code).toBe('ACCOUNT_EXISTS');
      expect(other.token).toBeTruthy();
      await http().post('/auth/login').send({ email, password: OWNER_PASSWORD }).expect(200);
    });
  });

  describe('purging unverified accounts', () => {
    const ageUser = (email: string, days: number) =>
      owner.query(
        `UPDATE users SET created_at = now() - make_interval(days => :days) WHERE email = :email`,
        {
          replacements: { email, days },
        },
      );
    const exists = async (table: 'users' | 'tenants', where: string, value: string) => {
      const [row] = await owner.query<{ n: string }>(
        `SELECT count(*) AS n FROM ${table} WHERE ${where} = :value`,
        { replacements: { value }, type: QueryTypes.SELECT },
      );
      return Number(row.n) > 0;
    };

    it('removes old unverified accounts with their company, and nothing else', async () => {
      const { AccountCleanupService } =
        await import('../src/modules/maintenance/services/account-cleanup.service.js');
      const cleanup = app.get(AccountCleanupService);

      const oldOne = `old-${uniq()}@test.invalid`;
      const oldCompany = `Old ${uniq()}`;
      await signup(oldOne, ATTACKER_PASSWORD, oldCompany);
      const fresh = `fresh-${uniq()}@test.invalid`;
      await signup(fresh, ATTACKER_PASSWORD);
      const verified = `verified-${uniq()}@test.invalid`;
      const verifiedCompanyName = `Verified ${uniq()}`;
      await signup(verified, ATTACKER_PASSWORD, verifiedCompanyName);
      await http()
        .post('/auth/verify-email')
        .send({ token: tokenFrom(mail.last('verify', verified)?.url) })
        .expect(204);
      await ageUser(oldOne, 8);
      await ageUser(verified, 30);

      const result = await cleanup.purgeUnverified();
      expect(result.users).toBeGreaterThanOrEqual(1);

      expect(await exists('users', 'email', oldOne)).toBe(false);
      expect(await exists('tenants', 'name', oldCompany)).toBe(false);
      expect(await exists('users', 'email', fresh)).toBe(true); // newer than the cut-off
      expect(await exists('users', 'email', verified)).toBe(true); // verified, however old
      expect(await exists('tenants', 'name', verifiedCompanyName)).toBe(true);
    });

    it('lets the address sign up again after the purge', async () => {
      const { AccountCleanupService } =
        await import('../src/modules/maintenance/services/account-cleanup.service.js');
      const email = `again-${uniq()}@test.invalid`;
      await signup(email, ATTACKER_PASSWORD);
      await http()
        .post('/auth/signup')
        .send({
          fullName: 'Real',
          email,
          password: VICTIM_PASSWORD,
          companyName: 'Real Co',
          locale: 'en',
        })
        .expect(409);
      await ageUser(email, 8);
      await app.get(AccountCleanupService).purgeUnverified();
      await signup(email, VICTIM_PASSWORD);
    });
  });
});
