import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Sequelize } from 'sequelize-typescript';
import request from 'supertest';
import { FakeMail, closeAll, resetDatabase, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);

describe('master data (e2e)', () => {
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

  async function company() {
    const email = `owner-${uniq()}@test.invalid`;
    await http()
      .post('/auth/signup')
      .send({
        fullName: 'Owner',
        email,
        password: PASSWORD,
        companyName: `Co ${uniq()}`,
        locale: 'en',
      })
      .expect(201);
    await http()
      .post('/auth/verify-email')
      .send({ token: tokenFrom(mail.last('verify', email)?.url) })
      .expect(204);
    const login = await http().post('/auth/login').send({ email, password: PASSWORD }).expect(200);
    return { email, token: login.body.accessToken as string };
  }

  /** Invites a brand-new person with the given role and returns their session token. */
  async function join(ownerToken: string, role: 'editor' | 'admin') {
    const email = `${role}-${uniq()}@test.invalid`;
    await http().post('/team/invitations').set(as(ownerToken)).send({ email, role }).expect(201);
    const res = await http()
      .post('/invitations/register')
      .send({
        token: tokenFrom(mail.last('invite', email)?.url),
        fullName: 'Staff',
        password: PASSWORD,
        locale: 'en',
      })
      .expect(200);
    return res.body.accessToken as string;
  }

  describe('reference lists', () => {
    it('seeds the four baggage types for a new company and keeps them editable', async () => {
      const a = await company();
      const list = await http().get('/baggage-types').set(as(a.token)).expect(200);
      expect(list.body.items.map((b: { name: string }) => b.name).sort()).toEqual([
        'Backpack',
        'Big',
        'Cabin',
        'Medium',
      ]);
      const big = list.body.items.find((b: { name: string }) => b.name === 'Big');
      const edited = await http()
        .patch(`/baggage-types/${big.id}`)
        .set(as(a.token))
        .send({ name: 'Large', defaultMaxWeightKg: 32, defaultEmptyWeightKg: 4.5 })
        .expect(200);
      expect(edited.body).toMatchObject({
        name: 'Large',
        defaultMaxWeightKg: 32,
        defaultEmptyWeightKg: 4.5,
      });
    });

    it('keeps names unique among active rows, and archiving frees the name', async () => {
      const a = await company();
      const first = await http()
        .post('/categories')
        .set(as(a.token))
        .send({ name: 'Clothes' })
        .expect(201);
      const dup = await http()
        .post('/categories')
        .set(as(a.token))
        .send({ name: ' clothes ' })
        .expect(409);
      expect(dup.body.code).toBe('NAME_TAKEN');

      await http().post(`/categories/${first.body.id}/archive`).set(as(a.token)).expect(200);
      await http().post('/categories').set(as(a.token)).send({ name: 'Clothes' }).expect(201);
      const clash = await http()
        .post(`/categories/${first.body.id}/unarchive`)
        .set(as(a.token))
        .expect(409);
      expect(clash.body.code).toBe('NAME_TAKEN');

      const active = await http().get('/categories').set(as(a.token)).expect(200);
      const archived = await http()
        .get('/categories?archived=archived')
        .set(as(a.token))
        .expect(200);
      const all = await http().get('/categories?archived=all').set(as(a.token)).expect(200);
      expect([active.body.meta.total, archived.body.meta.total, all.body.meta.total]).toEqual([
        1, 1, 2,
      ]);
    });

    it('paginates, searches and rejects unknown sort keys', async () => {
      const a = await company();
      for (const n of ['Shoes', 'Food', 'Paper', 'Cosmetics', 'Toys']) {
        await http().post('/categories').set(as(a.token)).send({ name: n }).expect(201);
      }
      const p1 = await http().get('/categories?limit=2&sort=name').set(as(a.token)).expect(200);
      expect(p1.body.items.map((c: { name: string }) => c.name)).toEqual(['Cosmetics', 'Food']);
      expect(p1.body.meta).toMatchObject({ total: 5, totalPages: 3, hasMore: true });
      const found = await http().get('/categories?q=SHO').set(as(a.token)).expect(200);
      expect(found.body.items).toHaveLength(1);
      await http().get('/categories?sort=tenant_id').set(as(a.token)).expect(400);
      await http().get('/categories?limit=500').set(as(a.token)).expect(400);
    });

    it('stores airline codes in capitals and rejects bad ones', async () => {
      const a = await company();
      const ok = await http()
        .post('/airlines')
        .set(as(a.token))
        .send({ name: 'Turkish Airlines', iataCode: 'tk' })
        .expect(201);
      expect(ok.body.iataCode).toBe('TK');
      await http()
        .post('/airlines')
        .set(as(a.token))
        .send({ name: 'Bad', iataCode: 'T' })
        .expect(400);
    });

    it('never shows one company the lists of another', async () => {
      const a = await company();
      const b = await company();
      const made = await http()
        .post('/categories')
        .set(as(a.token))
        .send({ name: 'Secret' })
        .expect(201);
      const list = await http().get('/categories').set(as(b.token)).expect(200);
      expect(list.body.items.map((c: { name: string }) => c.name)).not.toContain('Secret');
      await http()
        .patch(`/categories/${made.body.id}`)
        .set(as(b.token))
        .send({ name: 'Hacked' })
        .expect(404);
      await http().post(`/categories/${made.body.id}/archive`).set(as(b.token)).expect(404);
    });

    it('lets editors read but not write, and keeps customers out', async () => {
      const a = await company();
      const editor = await join(a.token, 'editor');
      await http().get('/categories').set(as(editor)).expect(200);
      await http().get('/customers').set(as(editor)).expect(200);
      await http().get('/countries').set(as(editor)).expect(200);
      await http().post('/categories').set(as(editor)).send({ name: 'X' }).expect(403);
      await http().post('/customers').set(as(editor)).send({ name: 'X' }).expect(403);
      await http().get('/categories').expect(401);
    });
  });

  describe('countries', () => {
    it('is seeded, paginated and searchable in every language', async () => {
      const a = await company();
      const all = await http().get('/countries?limit=100').set(as(a.token)).expect(200);
      expect(all.body.meta.total).toBeGreaterThan(200);
      expect(all.body.items).toHaveLength(100);
      const arabic = await http()
        .get(`/countries?q=${encodeURIComponent('مصر')}`)
        .set(as(a.token))
        .expect(200);
      expect(arabic.body.items.map((c: { code: string }) => c.code)).toContain('EG');
      const turkey = await http().get('/countries?q=TR').set(as(a.token)).expect(200);
      expect(turkey.body.items.find((c: { code: string }) => c.code === 'TR')).toMatchObject({
        defaultCurrency: 'TRY',
      });
    });
  });

  describe('customers', () => {
    it('keeps exactly one default phone and address', async () => {
      const a = await company();
      const created = await http()
        .post('/customers')
        .set(as(a.token))
        .send({
          name: 'Amira',
          phones: [
            { number: '+20 100 000 0001', label: 'Mobile' },
            { number: '+20 100 000 0002', isWhatsapp: true },
          ],
          addresses: [{ countryCode: 'eg', city: 'Cairo', line: '1 Tahrir St', isDefault: true }],
        })
        .expect(201);
      expect(created.body.phones.map((p: { isDefault: boolean }) => p.isDefault)).toEqual([
        true,
        false,
      ]);
      expect(created.body.addresses[0]).toMatchObject({ countryCode: 'EG', isDefault: true });

      const switched = await http()
        .patch(`/customers/${created.body.id}`)
        .set(as(a.token))
        .send({
          phones: [{ number: '+20 100 000 0001' }, { number: '+20 100 000 0002', isDefault: true }],
        })
        .expect(200);
      expect(switched.body.phones[0]).toMatchObject({
        number: '+20 100 000 0002',
        isDefault: true,
      });
      expect(switched.body.addresses).toHaveLength(1);

      const two = await http()
        .patch(`/customers/${created.body.id}`)
        .set(as(a.token))
        .send({
          phones: [
            { number: '+20 1', isDefault: true },
            { number: '+20 2', isDefault: true },
          ],
        })
        .expect(400);
      expect(['INVALID_DEFAULT', 'VALIDATION', undefined]).toContain(two.body.code);
    });

    it('rejects an unknown country and returns the detail with its portal state', async () => {
      const a = await company();
      const bad = await http()
        .post('/customers')
        .set(as(a.token))
        .send({ name: 'X', addresses: [{ countryCode: 'ZZ', line: 'Nowhere' }] })
        .expect(400);
      expect(bad.body.code).toBe('UNKNOWN_COUNTRY');
      const ok = await http().post('/customers').set(as(a.token)).send({ name: 'Y' }).expect(201);
      const detail = await http().get(`/customers/${ok.body.id}`).set(as(a.token)).expect(200);
      expect(detail.body).toMatchObject({ name: 'Y', portal: 'none', phones: [], addresses: [] });
    });

    it('isolates customers between companies', async () => {
      const a = await company();
      const b = await company();
      const made = await http()
        .post('/customers')
        .set(as(a.token))
        .send({ name: 'Mine' })
        .expect(201);
      await http().get(`/customers/${made.body.id}`).set(as(b.token)).expect(404);
      const list = await http().get('/customers').set(as(b.token)).expect(200);
      expect(list.body.meta.total).toBe(0);
    });

    it('gives a customer portal access tied to their record', async () => {
      const a = await company();
      const editor = await join(a.token, 'editor');
      const c = await http()
        .post('/customers')
        .set(as(a.token))
        .send({ name: 'Portal Pat' })
        .expect(201);
      const email = `pat-${uniq()}@test.invalid`;

      await http()
        .post(`/customers/${c.body.id}/portal-invite`)
        .set(as(editor))
        .send({ email })
        .expect(403);
      await http()
        .post(`/customers/${c.body.id}/portal-invite`)
        .set(as(a.token))
        .send({ email })
        .expect(201);
      expect((await http().get(`/customers/${c.body.id}`).set(as(a.token))).body.portal).toBe(
        'invited',
      );

      const joined = await http()
        .post('/invitations/register')
        .send({
          token: tokenFrom(mail.last('invite', email)?.url),
          fullName: 'Pat',
          password: PASSWORD,
          locale: 'en',
        })
        .expect(200);
      expect(joined.body.role).toBe('customer');
      expect((await http().get(`/customers/${c.body.id}`).set(as(a.token))).body.portal).toBe(
        'active',
      );

      // The customer sees none of the staff areas.
      const customer = joined.body.accessToken as string;
      await http().get('/customers').set(as(customer)).expect(403);
      await http().get('/categories').set(as(customer)).expect(403);
      await http().get('/team/members').set(as(customer)).expect(403);

      // One login per customer, and the role cannot be switched.
      const again = await http()
        .post(`/customers/${c.body.id}/portal-invite`)
        .set(as(a.token))
        .send({ email: `other-${uniq()}@test.invalid` })
        .expect(409);
      expect(again.body.code).toBe('PORTAL_ALREADY_INVITED');
      const members = await http().get('/team/members?role=customer').set(as(a.token)).expect(200);
      const swapped = await http()
        .patch(`/team/members/${members.body.items[0].id}`)
        .set(as(a.token))
        .send({ role: 'editor' })
        .expect(403);
      expect(swapped.body.code).toBe('CANNOT_MODIFY_MEMBER');
    });
  });

  describe('travelers', () => {
    it('keeps phones with one default and archives instead of deleting', async () => {
      const a = await company();
      const t = await http()
        .post('/travelers')
        .set(as(a.token))
        .send({ name: 'Omar', idNote: 'Passport A123', phones: [{ number: '+90 500 000 0000' }] })
        .expect(201);
      expect(t.body.phones[0].isDefault).toBe(true);
      await http().post(`/travelers/${t.body.id}/archive`).set(as(a.token)).expect(200);
      expect((await http().get('/travelers').set(as(a.token))).body.meta.total).toBe(0);
      const archived = await http()
        .get('/travelers?archived=archived')
        .set(as(a.token))
        .expect(200);
      expect(archived.body.items[0]).toMatchObject({
        name: 'Omar',
        archivedAt: expect.any(String),
      });
    });
  });
});
