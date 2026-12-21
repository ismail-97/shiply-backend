import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { Sequelize } from 'sequelize-typescript';
import { FakeMail, closeAll, resetDatabase, useTestEnv } from './helpers.js';

useTestEnv({ RATE_LIMIT_ENABLED: 'true' });

describe('rate limiting (e2e)', () => {
  let app: INestApplication;
  let owner: Sequelize;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    owner = await resetDatabase();
    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const { MailService } = await import('../src/modules/mail/mail.service.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailService)
      .useValue(new FakeMail())
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(() => closeAll(app, owner));

  it('blocks repeated attempts against one account (10 per 15 minutes), from any IP', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await http()
        .post('/auth/login')
        .send({ email: 'victim@test.invalid', password: `guess-${i}` });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  it('does not let one account block a different account', async () => {
    const res = await http()
      .post('/auth/login')
      .send({ email: 'someone-else@test.invalid', password: 'whatever12345' });
    expect(res.status).toBe(401);
  });

  it('limits per IP across routes (20 per minute on /auth)', async () => {
    let limited = 0;
    for (let i = 0; i < 25; i++) {
      const res = await http().post('/auth/refresh');
      if (res.status === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
  });

  it('does not throttle the health check', async () => {
    for (let i = 0; i < 30; i++) await http().get('/health').expect(200);
  });
});
