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

  it('charges the costs of a shipment to the customer, and never counts them as profit', async () => {
    const c = await company(usdTicket);
    const path = `/shipments/${c.shipment.id}/costs`;
    const trip = async () => (await get(c.token, `/reports/tickets/${c.ticket.id}`)) as object;
    const refused = await post(c.token, path, { label: 'Taxi', amount: 100, currency: 'USD' }, 400);
    expect(refused.code).toBe('RATE_REQUIRED');

    // Priced in USD, so an amount in EGP needs a rate towards that too.
    const delivery = { label: 'Delivery', amount: 5_000, currency: 'EGP' };
    expect((await post(c.token, path, delivery, 400)).code).toBe('RATE_REQUIRED');
    const first = await post(c.token, path, { ...delivery, priceRate: USD(50) });
    const taxi = { label: 'Taxi', amount: 100, currency: 'USD', rate: USD(50) };
    const { id, shipmentId, ticketId } = await post(c.token, path, taxi);
    expect([shipmentId, ticketId]).toEqual([c.shipment.id, null]);
    expect(await trip()).toMatchObject({
      shipmentCosts: 0,
      profit: -50_000,
      items: [{ costs: 10_000, estimate: { currency: 'USD', total: 4_200 } }],
    });
    const price = () => get(c.token, `/shipments/${c.shipment.id}/price`);
    const status = async () =>
      (await get(c.token, `/shipments/${c.shipment.id}`)).paymentStatus as string;
    expect(await price()).toMatchObject({
      total: 4_200,
      charges: [
        { label: 'Delivery', amount: 100 },
        { label: 'Taxi', amount: 100 },
      ],
    });

    // Still open after the customer paid it all: the new one is owed on top.
    await pay(c.token, c.shipment.id, 4_200, 50);
    expect(await status()).toBe('paid');
    const tape = { label: 'Tape', amount: 1_000, currency: 'EGP', priceRate: USD(50) };
    await post(c.token, path, tape);
    expect(await status()).toBe('partial');
    expect(await price()).toMatchObject({ total: 4_220, paid: 4_200, balance: 20 });
    expect((await get(c.token, '/shipments')).items[0].price.total).toBe(4_220);
    await post(c.token, `/tickets/${c.ticket.id}/costs`, {
      label: 'Customs',
      amount: 2_000,
      currency: 'EGP',
    });
    expect(await trip()).toMatchObject({
      revenue: 211_000,
      collected: 210_000,
      otherCosts: 2_000,
      shipmentCosts: 11_000,
      profit: 148_000,
      items: [{ invoiced: { currency: 'USD', total: 4_220, paid: 4_200 } }],
    });
    expect((await get(c.token, path)).items).toHaveLength(3);
    expect((await get(c.token, `/tickets/${c.ticket.id}/costs`)).items).toHaveLength(1);

    // What the customer already paid for stays until the payment is voided.
    const paidFor = await post(c.token, `/costs/${id}/archive`, {}, 409);
    expect(paidFor.code).toBe('COST_ALREADY_PAID');
    const [payment] = (await get(c.token, `/payments?shipmentId=${c.shipment.id}`)).items;
    await post(c.token, `/payments/${payment.id}/void`, { reason: 'Wrong' }, 200);
    await post(c.token, `/costs/${id}/archive`, {}, 200);
    await pay(c.token, c.shipment.id, 4_120, 50);
    expect(await status()).toBe('paid');
    expect((await post(c.token, `/costs/${first.id}/archive`, {}, 409)).code).toBe(
      'COST_ALREADY_PAID',
    );
    const [march] = (await get(c.token, '/reports/months')).items;
    expect(march).toMatchObject({ revenue: 206_000, shipmentCosts: 6_000, profit: 148_000 });

    // After the company's currency changes, both need a rate again.
    await patch(c.token, '/settings', { baseCurrency: 'TRY' });
    expect(await trip()).toMatchObject({ profit: null, missing: ['NO_RATE'] });
  });

  it('counts the costs of a shipment on the ticket it rides on', async () => {
    const c = await company(usdTicket);
    const path = `/shipments/${c.shipment.id}`;
    await post(c.token, `${path}/costs`, {
      label: 'Delivery',
      amount: 500,
      currency: 'EGP',
      priceRate: USD(50),
    });
    await pay(c.token, c.shipment.id, 1_000, 50);
    const traveler = await post(c.token, '/travelers', { name: 'Omar' });
    const second = await post(c.token, '/tickets', {
      travelerId: traveler.id,
      legs: [{ flightId: c.ticket.legs[0].flight.id }],
    });
    const costsOf = async (id: string) =>
      (await get(c.token, `/reports/tickets/${id}`)).shipmentCosts as number;
    expect([await costsOf(c.ticket.id), await costsOf(second.id)]).toEqual([500, 0]);
    await patch(c.token, path, { ticketLegId: second.legs[0].id });
    expect([await costsOf(c.ticket.id), await costsOf(second.id)]).toEqual([0, 500]);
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
    await get(editor, `/shipments/${c.shipment.id}/costs`, 403);
    const spent = { label: 'Taxi', amount: 1, currency: 'EGP' };
    await post(editor, `/shipments/${c.shipment.id}/costs`, spent, 403);
    await patch(editor, `/tickets/${c.ticket.id}`, { costRate: USD(1) }, 403);
    expect(await get(editor, `/tickets/${c.ticket.id}`)).not.toHaveProperty('costRate');

    const other = await company();
    await get(other.token, `/reports/tickets/${c.ticket.id}`, 404);
    await get(other.token, `/tickets/${c.ticket.id}/costs`, 404);
    await get(other.token, `/shipments/${c.shipment.id}/costs`, 404);
    await post(other.token, `/shipments/${c.shipment.id}/costs`, spent, 404);
    expect((await get(other.token, '/reports/tickets')).items).toHaveLength(1);
  });
});
