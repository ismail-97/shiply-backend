import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { Sequelize } from 'sequelize-typescript';
import { FakeMail, closeAll, resetDatabase, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';

// Test-only routes: one declares no check, one is open to any signed-in user.
@Controller('probe')
class ProbeController {
  @Get('undeclared')
  undeclared() {
    return { ok: true };
  }

  @Can.Anyone()
  @Get('open')
  open() {
    return { ok: true };
  }
}

describe('authorization (e2e)', () => {
  let app: INestApplication;
  let owner: Sequelize;
  let token: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    owner = await resetDatabase();
    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const { MailService } = await import('../src/modules/mail/mail.service.js');
    const mail = new FakeMail();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [ProbeController],
    })
      .overrideProvider(MailService)
      .useValue(mail)
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();

    const email = 'authz@test.invalid';
    await http()
      .post('/auth/signup')
      .send({
        fullName: 'Authz User',
        email,
        password: PASSWORD,
        companyName: 'Authz Co',
        locale: 'en',
      })
      .expect(201);
    await http()
      .post('/auth/verify-email')
      .send({ token: tokenFrom(mail.last('verify', email)?.url) })
      .expect(204);
    token = (await http().post('/auth/login').send({ email, password: PASSWORD }).expect(200)).body
      .accessToken;
  });

  afterAll(() => closeAll(app, owner));

  it('answers 401 without a token', async () => {
    await http().get('/probe/open').expect(401);
  });

  it('answers 403 to a signed-in user on a route that declares no check', async () => {
    await http().get('/probe/undeclared').set('Authorization', `Bearer ${token}`).expect(403);
  });

  it('lets a signed-in user through a route marked @Can.Anyone()', async () => {
    await http().get('/probe/open').set('Authorization', `Bearer ${token}`).expect(200);
  });

  it('keeps the real endpoints reachable', async () => {
    await http().get('/auth/me').set('Authorization', `Bearer ${token}`).expect(200);
    await http().get('/health').expect(200);
  });
});
