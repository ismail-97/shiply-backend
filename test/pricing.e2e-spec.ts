import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Sequelize } from 'sequelize-typescript';
import request from 'supertest';
import { FakeMail, closeAll, resetDatabase, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);

describe('pricing and payments (e2e)', () => {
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
  const patch = async (token: string, path: string, body: object, status = 200) =>
    (await http().patch(path).set(as(token)).send(body).expect(status)).body;
  const put = async (token: string, path: string, body: object, status = 200) =>
    (await http().put(path).set(as(token)).send(body).expect(status)).body;
  const get = async (token: string, path: string, status = 200) =>
    (await http().get(path).set(as(token)).expect(status)).body;

  async function register(url: string | undefined) {
    const res = await http()
      .post('/invitations/register')
      .send({ token: tokenFrom(url), fullName: 'Invited', password: PASSWORD })
      .expect(200);
    return res.body.accessToken as string;
  }

  /** A company (base EGP) with a TR to EG leg, two categories and one shipment of both. */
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
    });
    const clothes = (await post(token, '/categories', { name: 'Clothes' })).id as string;
    const shoes = (await post(token, '/categories', { name: 'Shoes' })).id as string;
    const customer = await post(token, '/customers', { name: `Mona ${uniq()}` });
    const shipment = await post(token, '/shipments', {
      customerId: customer.id,
      ticketLegId: ticket.legs[0].id,
      items: [
        { categoryId: clothes, quantity: 10, weightKg: 12.5 },
        { categoryId: shoes, quantity: 3, weightKg: 4 },
      ],
    });
    return { token, clothes, shoes, customer, shipment, legId: ticket.legs[0].id as string };
  }

  type Company = Awaited<ReturnType<typeof company>>;

  async function priceList(
    c: Company,
    items: object[],
    over: object = {},
  ): Promise<{ id: string }> {
    const list = await post(c.token, '/price-lists', {
      name: `List ${uniq()}`,
      currency: 'USD',
      isDefault: true,
      ...over,
    });
    await post(c.token, `/price-lists/${list.id}/versions`, {
      effectiveFrom: '2020-01-01',
      items,
    });
    return list;
  }

  /** Clothes 2.00 USD per kg, shoes 5.00 USD per pair: 25.00 + 15.00. */
  const standard = (c: Company) =>
    priceList(c, [
      { categoryId: c.clothes, unit: 'kg', amount: 200 },
      { categoryId: c.shoes, unit: 'unit', amount: 500 },
    ]);

  const price = (c: Company) => get(c.token, `/shipments/${c.shipment.id}/price`);
  const pay = (c: Company, body: object, status = 201) =>
    post(
      c.token,
      `/shipments/${c.shipment.id}/payments`,
      { paidOn: '2026-12-01', ...body },
      status,
    );
  const toEgp = { from: 'USD', to: 'EGP', rate: 50 };

  it('prices live from the list, with the route price winning', async () => {
    const c = await company();
    expect((await price(c)).total).toBeNull();

    const list = await standard(c);
    expect(await price(c)).toMatchObject({ currency: 'USD', total: 4000, locked: false });

    await post(c.token, `/price-lists/${list.id}/versions`, {
      effectiveFrom: '2021-01-01',
      items: [
        { unit: 'kg', amount: 100 },
        { unit: 'kg', amount: 300, originCountry: 'TR', destinationCountry: 'EG' },
      ],
    });
    // 16.5 kg at 3.00 under the catch-all on this route.
    expect((await price(c)).total).toBe(4950);
  });

  it('lets a customer list override the default for what it covers', async () => {
    const c = await company();
    await standard(c);
    const own = await priceList(c, [{ categoryId: c.shoes, unit: 'unit', amount: 100 }], {
      isDefault: false,
    });
    await put(c.token, `/price-lists/customers/${c.customer.id}`, { priceListId: own.id });
    expect((await price(c)).total).toBe(2800);
  });

  it('applies hand-entered prices and discounts', async () => {
    const c = await company();
    await standard(c);
    const quote = await put(c.token, `/shipments/${c.shipment.id}/pricing`, {
      overrides: [{ categoryId: c.shoes, unit: 'unit', amount: 400 }],
      adjustments: [{ label: 'Loyal customer', amount: -700 }],
    });
    expect(quote.total).toBe(3000);
    await put(
      c.token,
      `/shipments/${c.shipment.id}/pricing`,
      { adjustments: [{ label: 'Too much', amount: -100_000 }] },
      400,
    );
    expect((await price(c)).total).toBe(3000);
  });

  it('freezes the price at the first payment and locks the goods', async () => {
    const c = await company();
    const list = await standard(c);
    const first = await pay(c, { amount: 50_000, currency: 'EGP', rates: [toEgp] });
    expect(first).toMatchObject({ invoiceAmount: 1000, baseAmount: 50_000 });

    await post(c.token, `/price-lists/${list.id}/versions`, {
      effectiveFrom: '2022-01-01',
      items: [{ unit: 'kg', amount: 9999 }],
    });
    expect(await price(c)).toMatchObject({
      locked: true,
      total: 4000,
      paid: 1000,
      balance: 3000,
      paymentStatus: 'partial',
    });

    const path = `/shipments/${c.shipment.id}`;
    await patch(c.token, path, { items: [] }, 409);
    await put(c.token, `${path}/pricing`, {}, 409);
    await post(c.token, `${path}/archive`, {}, 409);
    await patch(c.token, path, { notes: 'still editable' });
    expect((await get(c.token, path)).priceLocked).toBe(true);
  });

  it('requires a price for every line and a rate for every conversion', async () => {
    const c = await company();
    expect((await pay(c, { amount: 100, currency: 'EGP' }, 409)).code).toBe('PRICE_MISSING');
    await standard(c);
    expect((await pay(c, { amount: 100, currency: 'EGP' }, 400)).code).toBe('RATE_REQUIRED');
    // USD settles a USD invoice directly, but its worth in EGP still needs a rate.
    expect((await pay(c, { amount: 100, currency: 'USD' }, 400)).code).toBe('RATE_REQUIRED');
    // A refused first payment must not leave an invoice behind.
    expect((await price(c)).locked).toBe(false);
  });

  it('rejects overpayment and forgives rounding', async () => {
    const c = await company();
    await standard(c);
    await pay(c, { amount: 4100, currency: 'USD', rates: [toEgp] }, 409);
    // 2000.10 EGP converts to 40.002 USD, within the slack.
    const paid = await pay(c, { amount: 200_100, currency: 'EGP', rates: [toEgp] });
    expect(paid.invoiceAmount).toBe(4000);
    expect((await price(c)).paymentStatus).toBe('paid');
  });

  it('voids payments, unlocking the price once none is left', async () => {
    const c = await company();
    await standard(c);
    const a = await pay(c, { amount: 1000, currency: 'USD', rates: [toEgp] });
    const b = await pay(c, { amount: 3000, currency: 'USD', rates: [toEgp] });

    await post(c.token, `/payments/${b.id}/void`, { reason: 'typo' }, 200);
    expect(await price(c)).toMatchObject({ paymentStatus: 'partial', paid: 1000, locked: true });
    await post(c.token, `/payments/${b.id}/void`, { reason: 'again' }, 409);

    await post(c.token, `/payments/${a.id}/void`, { reason: 'wrong shipment' }, 200);
    expect(await price(c)).toMatchObject({ paymentStatus: 'unpaid', paid: 0, locked: false });
    const all = await get(c.token, `/payments?shipmentId=${c.shipment.id}`);
    expect(all.items).toHaveLength(2);
    expect(all.items[0].voided.reason).toBeDefined();

    await pay(c, { amount: 100, currency: 'USD', rates: [toEgp] });
    expect((await price(c)).invoiceNumber).toBe(2);
  });

  it('suggests the last confirmed rate in either direction', async () => {
    const c = await company();
    await standard(c);
    expect((await get(c.token, '/exchange-rates/latest?from=EGP&to=USD')).rate).toBeNull();
    await pay(c, { amount: 100, currency: 'USD', rates: [toEgp] });
    const latest = await get(c.token, '/exchange-rates/latest?from=EGP&to=USD');
    expect(latest.rate).toMatchObject(toEgp);
  });

  it('shows editors the price only, and customers only their own', async () => {
    const c = await company();
    await standard(c);
    const email = `editor-${uniq()}@test.invalid`;
    await post(c.token, '/team/invitations', { email, role: 'editor' });
    const editor = await register(mail.last('invite', email)?.url);
    await get(editor, `/shipments/${c.shipment.id}/price`, 404);
    const { user } = await get(editor, '/auth/me');
    await patch(c.token, `/shipments/${c.shipment.id}`, { assigneeIds: [user.id] });

    expect((await get(editor, `/shipments/${c.shipment.id}/price`)).total).toBe(4000);
    await get(editor, '/price-lists', 403);
    await get(editor, '/payments', 403);
    await put(editor, `/shipments/${c.shipment.id}/pricing`, {}, 403);

    const customerEmail = `customer-${uniq()}@test.invalid`;
    await post(c.token, `/customers/${c.customer.id}/portal-invite`, { email: customerEmail });
    const portal = await register(mail.last('invite', customerEmail)?.url);
    expect((await get(portal, `/portal/shipments/${c.shipment.id}/price`)).total).toBe(4000);
    await get(portal, `/shipments/${c.shipment.id}/price`, 403);
    await get(portal, '/price-lists', 403);

    const other = await company();
    await get(portal, `/portal/shipments/${other.shipment.id}/price`, 404);
    await get(other.token, `/shipments/${c.shipment.id}/price`, 404);
  });
});
