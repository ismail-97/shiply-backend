import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { QueryTypes } from 'sequelize';
import type { Sequelize } from 'sequelize-typescript';
import { FakeMail, closeAll, resetDatabase, useTestEnv } from './helpers.js';

// Production runs behind two proxies (Vercel, then Railway). The address kept for rate limits and the
// audit log must be the visitor's, not either proxy's.
useTestEnv({ TRUST_PROXY: '2' });

describe('client address behind two proxies (e2e)', () => {
  let app: INestApplication;
  let owner: Sequelize;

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

  it('records the visitor, and ignores an address the visitor invented', async () => {
    // The chain, left to right: a value the visitor made up, the visitor, Vercel (added by Railway).
    // The visitor can only add entries on the left, so those can never be mistaken for the visitor.
    await request(app.getHttpServer())
      .post('/auth/login')
      .set('X-Forwarded-For', '6.6.6.6, 203.0.113.7, 198.51.100.9')
      .send({ email: 'nobody@test.invalid', password: 'wrong password here' })
      .expect(401);

    const [row] = await owner.query<{ ip: string }>(
      `SELECT host(ip) AS ip FROM audit_logs WHERE action = 'login.failed' ORDER BY id DESC LIMIT 1`,
      { type: QueryTypes.SELECT },
    );
    // The last two entries belong to the two proxies; the one before them is the visitor.
    expect(row.ip).toBe('203.0.113.7');
  });
});
