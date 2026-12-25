import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { Sequelize } from 'sequelize-typescript';
import {
  FakeMail,
  closeAll,
  refreshCookie,
  resetDatabase,
  tokenFrom,
  useTestEnv,
} from './helpers.js';

// A deployment without Redis: one instance, no cache, in-process rate limits and realtime.
useTestEnv({ REDIS_URL: '', RATE_LIMIT_ENABLED: 'true' });

const PASSWORD = 'correct horse battery';

describe('running without Redis (e2e)', () => {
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

  it('reports ready without a redis entry', async () => {
    const res = await http().get('/health/ready').expect(200);
    expect(res.body.info).toHaveProperty('database');
    expect(res.body.info).not.toHaveProperty('redis');
  });

  it('signs in, serves requests, and logout still ends the session at once', async () => {
    const email = `owner-${randomUUID().slice(0, 8)}@test.invalid`;
    await http()
      .post('/auth/signup')
      .send({
        fullName: 'Test Owner',
        email,
        password: PASSWORD,
        companyName: 'Acme',
        locale: 'en',
      })
      .expect(201);
    await http()
      .post('/auth/verify-email')
      .send({ token: tokenFrom(mail.last('verify', email)?.url) })
      .expect(204);

    const res = await http().post('/auth/login').send({ email, password: PASSWORD }).expect(200);
    const me = () => http().get('/auth/me').set('Authorization', `Bearer ${res.body.accessToken}`);
    await me().expect(200);
    await http().post('/auth/logout').set('Cookie', refreshCookie(res)!).expect(204);
    await me().expect(401);
  });

  it('still rate limits, counting in memory', async () => {
    const attempt = () =>
      http().post('/auth/login').send({ email: 'nobody@test.invalid', password: 'wrong password' });
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await attempt()).status);
    expect(statuses).toContain(429);
  });
});
