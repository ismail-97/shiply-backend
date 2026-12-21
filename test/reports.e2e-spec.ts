import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Sequelize } from 'sequelize-typescript';
import request from 'supertest';
import { FakeMail, closeAll, resetDatabase, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);
const USD = (rate: number) => ({ from: 'USD', to: 'EGP', rate });

describe('costs and profit reports (e2e)', () => {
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

  const post = async (token: string, path: string, body: object = {}, status = 201) =>
    (await http().post(path).set(as(token)).send(body).expect(status)).body;
  const patch = async (token: string, path: string, body: object, status = 200) =>
    (await http().patch(path).set(as(token)).send(body).expect(status)).body;
  const get = async (token: string, path: string, status = 200) =>
    (await http().get(path).set(as(token)).expect(status)).body;

  /** A company (base EGP) with one TR to EG trip in March 2030 and one shipment of 10 kg. */
  async function company(ticketMoney: object = {}) {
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

    const airline = await post(token, '/airlines', { name: 'Turkish' });
    const traveler = await post(token, '/travelers', { name: `Ahmed ${uniq()}` });
    const flight = await post(token, '/flights', {
      airlineId: airline.id,
      flightNumber: 'TK690',
      originCountry: 'TR',
      originCity: 'Istanbul',
      destinationCountry: 'EG',
      destinationCity: 'Cairo',
      departsAt: '2030-03-10T14:30',
      arrivesAt: '2030-03-10T15:45',
    });
    const ticket = await post(token, '/tickets', {
      travelerId: traveler.id,
      legs: [{ flightId: flight.id }],
      ...ticketMoney,
    });
    const category = await post(token, '/categories', { name: 'Clothes' });
    const customer = await post(token, '/customers', { name: `Mona ${uniq()}` });
    const shipment = await post(token, '/shipments', {
      customerId: customer.id,
      ticketLegId: ticket.legs[0].id,
      items: [{ categoryId: category.id, quantity: 5, weightKg: 10 }],
    });
    // 4 USD per kg: the shipment is worth 40.00 USD.
    const list = await post(token, '/price-lists', {
      name: 'Main',
      currency: 'USD',
      isDefault: true,
    });
    await post(token, `/price-lists/${list.id}/versions`, {
      effectiveFrom: '2020-01-01',
      items: [{ categoryId: null, unit: 'kg', amount: 400 }],
    });
    return { token, ticket, shipment, traveler };
  }

  const usdTicket = {
    costAmount: 30_000,
    costCurrency: 'USD',
    paidShareAmount: 1_000,
    costRate: USD(50),
  };

  const pay = (token: string, shipmentId: string, amount: number, rate: number) =>
    post(token, `/shipments/${shipmentId}/payments`, {
      amount,
      currency: 'USD',
      rates: [USD(rate)],
      paidOn: '2030-03-01',
    });

  it('asks for a rate when a ticket cost is in another currency', async () => {
    const c = await company();
    const money = { costAmount: 100, costCurrency: 'USD' };
    const refused = await patch(c.token, `/tickets/${c.ticket.id}`, money, 400);
    expect(refused.code).toBe('RATE_REQUIRED');
    await patch(c.token, `/tickets/${c.ticket.id}`, { ...money, costRate: USD(50) });
    // The confirmed rate is kept when only the amount changes.
    await patch(c.token, `/tickets/${c.ticket.id}`, { costAmount: 200 });
    const [rows] = await owner.query(
      `SELECT cost_base_amount FROM tickets WHERE id = '${c.ticket.id}'`,
    );
    expect(rows).toEqual([{ cost_base_amount: '10000' }]);
  });

  it('works out profit from the invoice, the ticket share and other costs', async () => {
    const c = await company(usdTicket);
    const report = () => get(c.token, '/reports/tickets');

    let [trip] = (await report()).items;
    expect(trip).toMatchObject({ revenue: 0, awaiting: 1, ticketShare: 50_000, profit: -50_000 });
    let detail = await get(c.token, `/reports/tickets/${c.ticket.id}`);
    expect(detail.items[0]).toMatchObject({
      invoiced: null,
      estimate: { currency: 'USD', total: 4_000 },
    });

    // Half the invoice at 50: the whole invoice counts, only half is collected.
    await pay(c.token, c.shipment.id, 2_000, 50);
    const cost = await post(c.token, `/tickets/${c.ticket.id}/costs`, {
      label: 'Customs',
      amount: 25_000,
      currency: 'EGP',
    });
    [trip] = (await report()).items;
    expect(trip).toMatchObject({
      route: 'Istanbul → Cairo',
      departsAt: '2030-03-10T14:30',
      awaiting: 0,
      revenue: 200_000,
      collected: 100_000,
      ticketShare: 50_000,
      otherCosts: 25_000,
      profit: 125_000,
      missing: [],
    });

    // A later payment at another rate moves the weighted rate of the whole invoice.
    await pay(c.token, c.shipment.id, 2_000, 60);
    [trip] = (await report()).items;
    expect(trip).toMatchObject({ revenue: 220_000, collected: 220_000, profit: 145_000 });

    await post(c.token, `/costs/${cost.id}/archive`, {}, 200);
    const [march] = (await get(c.token, '/reports/months')).items;
    expect(march).toMatchObject({
      month: '2030-03',
      trips: 1,
      incomplete: 0,
      revenue: 220_000,
      profit: 170_000,
    });
    expect((await get(c.token, '/reports/tickets?month=2030-04')).items).toEqual([]);
    detail = await get(c.token, `/reports/tickets/${c.ticket.id}`);
    expect(detail.items[0].invoiced).toEqual({ currency: 'USD', total: 4_000, paid: 4_000 });
  });

  it('leaves a trip out of the totals while something is missing', async () => {
    const c = await company();
    let [trip] = (await get(c.token, '/reports/tickets')).items;
    expect(trip).toMatchObject({ profit: null, missing: ['NO_COST'] });

    await patch(c.token, `/tickets/${c.ticket.id}`, { costAmount: 5_000, costCurrency: 'EGP' });
    [trip] = (await get(c.token, '/reports/tickets')).items;
    expect(trip.missing).toEqual(['NO_SHARE']);
    const [month] = (await get(c.token, '/reports/months')).items;
    expect(month).toMatchObject({ trips: 0, incomplete: 1, profit: 0 });
  });

  it('flags amounts whose rate was to a former base currency', async () => {
    const c = await company(usdTicket);
    await patch(c.token, '/settings', { baseCurrency: 'TRY' });
    const [trip] = (await get(c.token, '/reports/tickets')).items;
    expect(trip).toMatchObject({ profit: null, missing: ['NO_RATE'] });
  });

  it('is closed to editors and other companies', async () => {
    const c = await company(usdTicket);
    const email = `editor-${uniq()}@test.invalid`;
    await post(c.token, '/team/invitations', { email, role: 'editor' });
    const res = await http()
      .post('/invitations/register')
      .send({
        token: tokenFrom(mail.last('invite', email)?.url),
        fullName: 'Editor',
        password: PASSWORD,
      })
      .expect(200);
    const editor = res.body.accessToken as string;
    await get(editor, '/reports/tickets', 403);
    await get(editor, '/reports/months', 403);
    await get(editor, `/tickets/${c.ticket.id}/costs`, 403);
    await patch(editor, `/tickets/${c.ticket.id}`, { costRate: USD(1) }, 403);
    expect(await get(editor, `/tickets/${c.ticket.id}`)).not.toHaveProperty('costRate');

    const other = await company();
    await get(other.token, `/reports/tickets/${c.ticket.id}`, 404);
    await get(other.token, `/tickets/${c.ticket.id}/costs`, 404);
    expect((await get(other.token, '/reports/tickets')).items).toHaveLength(1);
  });
});
