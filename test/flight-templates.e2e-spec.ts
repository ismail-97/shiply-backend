import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Sequelize } from 'sequelize-typescript';
import request from 'supertest';
import { FakeMail, closeAll, resetDatabase, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);

describe('flight templates (e2e)', () => {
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

  const post = async (token: string, path: string, body: object, status = 201) =>
    (await http().post(path).set(as(token)).send(body).expect(status)).body;
  const get = async (token: string, path: string) =>
    (await http().get(path).set(as(token)).expect(200)).body;

  /** A company with an airline, a traveler and its four seeded bag types. */
  async function company() {
    const email = `owner-${uniq()}@test.invalid`;
    await http()
      .post('/auth/signup')
      .send({ fullName: 'Owner', email, password: PASSWORD, companyName: `Co ${uniq()}` })
      .expect(201);
    await http()
      .post('/auth/verify-email')
      .send({ token: tokenFrom(mail.last('verify', email)?.url) })
      .expect(204);
    const login = await http().post('/auth/login').send({ email, password: PASSWORD }).expect(200);
    const token = login.body.accessToken as string;
    const airline = await post(token, '/airlines', { name: 'Turkish', iataCode: 'TK' });
    const traveler = await post(token, '/travelers', { name: `Ahmed ${uniq()}` });
    const types = (await get(token, '/baggage-types')).items as { id: string; name: string }[];
    const big = types.find((t) => t.name === 'Big')!;
    return { token, airlineId: airline.id as string, travelerId: traveler.id as string, big };
  }

  async function editor(ownerToken: string) {
    const email = `editor-${uniq()}@test.invalid`;
    await post(ownerToken, '/team/invitations', { email, role: 'editor' });
    const res = await http()
      .post('/invitations/register')
      .send({
        token: tokenFrom(mail.last('invite', email)?.url),
        fullName: 'Ed',
        password: PASSWORD,
      })
      .expect(200);
    return res.body.accessToken as string;
  }

  const body = (c: { airlineId: string }, over: object = {}) => ({
    airlineId: c.airlineId,
    flightNumber: 'tk 690',
    originCountry: 'TR',
    originCity: 'Istanbul',
    destinationCountry: 'EG',
    destinationCity: 'Cairo',
    departsTime: '14:30',
    arrivesTime: '15:45',
    ...over,
  });

  it('keeps a list of flight numbers with times of day, for owners and editors alike', async () => {
    const c = await company();
    const made = await post(c.token, '/flight-templates', body(c));
    expect(made).toMatchObject({
      flightNumber: 'TK690',
      departsTime: '14:30',
      arrivesTime: '15:45',
      arrivalDayOffset: 0,
      airline: { name: 'Turkish' },
    });

    const ed = await editor(c.token);
    const night = await post(
      ed,
      '/flight-templates',
      body(c, {
        flightNumber: 'TK691',
        departsTime: '23:10',
        arrivesTime: '01:20',
        arrivalDayOffset: 1,
      }),
    );
    expect(night.arrivalDayOffset).toBe(1);

    const list = await get(ed, '/flight-templates?q=691');
    expect(list.items.map((i: { flightNumber: string }) => i.flightNumber)).toEqual(['TK691']);
    const all = await get(c.token, '/flight-templates');
    expect(all.items.map((i: { flightNumber: string }) => i.flightNumber)).toEqual([
      'TK690',
      'TK691',
    ]);

    const edited = await http()
      .patch(`/flight-templates/${made.id}`)
      .set(as(ed))
      .send({ departsTime: '09:05' })
      .expect(200);
    expect(edited.body.departsTime).toBe('09:05');
  });

  it('refuses bad times, a taken number, an unknown airline and unknown countries', async () => {
    const c = await company();
    await post(c.token, '/flight-templates', body(c));
    await post(c.token, '/flight-templates', body(c, { departsTime: '25:00' }), 400);
    await post(c.token, '/flight-templates', body(c, { arrivalDayOffset: 3 }), 400);
    const taken = await post(c.token, '/flight-templates', body(c, { flightNumber: 'TK690' }), 409);
    expect(taken.code).toBe('FLIGHT_TEMPLATE_EXISTS');
    const stranger = await post(
      c.token,
      '/flight-templates',
      body(c, { flightNumber: 'TK1', airlineId: randomUUID() }),
      404,
    );
    expect(stranger.code).toBe('AIRLINE_NOT_FOUND');
    const country = await post(
      c.token,
      '/flight-templates',
      body(c, { flightNumber: 'TK2', originCountry: 'ZZ' }),
      400,
    );
    expect(country.code).toBe('UNKNOWN_COUNTRY');
  });

  it('frees a number when its template is archived, and is closed to other companies', async () => {
    const c = await company();
    const first = await post(c.token, '/flight-templates', body(c));
    await post(c.token, `/flight-templates/${first.id}/archive`, {}, 200);
    await post(c.token, '/flight-templates', body(c));
    const back = await post(c.token, `/flight-templates/${first.id}/unarchive`, {}, 409);
    expect(back.code).toBe('FLIGHT_TEMPLATE_EXISTS');

    const other = await company();
    expect((await get(other.token, '/flight-templates')).items).toEqual([]);
    await http()
      .patch(`/flight-templates/${first.id}`)
      .set(as(other.token))
      .send({ departsTime: '10:00' })
      .expect(404);
  });
});
