import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Sequelize } from 'sequelize-typescript';
import request from 'supertest';
import { FakeMail, closeAll, resetDatabase, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);
const TRY = (rate: number) => ({ from: 'TRY', to: 'EGP', rate });

describe('orders (e2e)', () => {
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

  type Method = 'get' | 'post' | 'patch';
  const call = async (
    token: string,
    method: Method,
    path: string,
    status: number,
    body?: object,
  ) => {
    const res = await http()
      [method](path)
      .set({ Authorization: `Bearer ${token}` })
      .send(body);
    expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBe(status);
    return res.body;
  };
  const get = (t: string, path: string, status = 200) => call(t, 'get', path, status);
  const post = (t: string, path: string, body: object = {}, status = 201) =>
    call(t, 'post', path, status, body);
  const patch = (t: string, path: string, body: object, status = 200) =>
    call(t, 'patch', path, status, body);

  /** A company in EGP with a ticket, a customer, and biscuits it counts in kg. */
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
    const traveler = await post(token, '/travelers', { name: 'Ahmed' });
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
      costAmount: 1_000,
      costCurrency: 'EGP',
      paidShareAmount: 1_000,
    });
    const customer = await post(token, '/customers', { name: 'Mona' });
    const biscuit = await post(token, '/products', {
      name: 'Biscuit',
      unit: 'kg',
      cost: { amount: 1_000, currency: 'TRY' },
      price: { amount: 2_000, currency: 'EGP' },
    });
    const shipment = {
      customerId: customer.id as string,
      ticketLegId: ticket.legs[0].id as string,
    };
    const perfume = await post(token, '/products', { name: 'Perfume' });
    const legId = ticket.legs[0].id as string;
    return { token, ticket, flight, traveler, customer, biscuit, perfume, shipment, legId };
  }

  async function invite(token: string) {
    const email = `editor-${uniq()}@test.invalid`;
    await post(token, '/team/invitations', { email, role: 'editor' });
    const res = await http()
      .post('/invitations/register')
      .send({
        token: tokenFrom(mail.last('invite', email)?.url),
        fullName: 'Editor',
        password: PASSWORD,
      })
      .expect(200);
    return res.body.accessToken as string;
  }

  type Company = Awaited<ReturnType<typeof company>>;

  /** Stock that is here: so many kg of biscuits bought at 100.00 a kg, with or without the ticket. */
  async function lot(c: Company, quantity: number, ticketLegId: string | null = null) {
    const cost = { amount: 10_000, currency: 'EGP' };
    const body = { productId: c.biscuit.id, ticketLegId, quantity, cost };
    const { id } = await post(c.token, '/stock', body);
    if (ticketLegId) await post(c.token, `/stock/${id}/arrive`, { quantity }, 200);
    return id as string;
  }

  const draft = (c: Company, ...lines: [lotId: string, quantity: number, price?: number][]) => ({
    customerId: c.customer.id as string,
    currency: 'EGP',
    lines: lines.map(([stockLotId, quantity, price = 20_000]) => ({ stockLotId, quantity, price })),
  });
  const money = (amount: number, currency = 'EGP', rates: object[] = []) => ({
    amount,
    currency,
    rates,
    paidOn: '2030-04-01',
  });
  const stockOf = async (c: Company, id: string) =>
    (await get(c.token, '/stock?limit=100')).items.find((l: { id: string }) => l.id === id);

  it('takes goods of two tickets out of the stock when it is saved', async () => {
    const c = await company();
    const old = await lot(c, 1);
    const fresh = await lot(c, 10, c.legId);
    const order = await post(c.token, '/orders', {
      ...draft(c, [old, 1], [fresh, 4.5, 22_000]),
      note: 'Call first',
    });
    expect(order).toMatchObject({
      number: 1,
      customer: { name: 'Mona' },
      currency: 'EGP',
      status: 'unpaid',
      note: 'Call first',
      lines: [
        { product: { name: 'Biscuit' }, unit: 'kg', ticket: null, quantity: 1, amount: 20_000 },
        { ticket: { id: c.ticket.id }, quantity: 4.5, returned: 0, price: 22_000, amount: 99_000 },
      ],
      returns: [],
      total: 119_000,
      paid: 0,
      balance: 119_000,
      editable: true,
      createdBy: 'Owner',
    });
    expect(await stockOf(c, old)).toMatchObject({ sold: 1, remaining: 0, state: 'finished' });
    expect(await stockOf(c, fresh)).toMatchObject({ quantity: 10, sold: 4.5, remaining: 5.5 });
    expect((await get(c.token, '/stock?state=available')).meta.total).toBe(1);
    expect((await get(c.token, '/stock?state=finished')).meta.total).toBe(1);

    // What was sold can neither be lost, nor be corrected or taken away.
    const loss = { quantity: 5.501, reason: 'expired' };
    expect((await post(c.token, `/stock/${fresh}/losses`, loss, 409)).code).toBe(
      'STOCK_NOT_ENOUGH',
    );
    const less = await patch(c.token, `/stock/${fresh}`, { quantity: 4 }, 409);
    expect(less.code).toBe('STOCK_NOT_ENOUGH');
    const gone = await post(c.token, `/stock/${fresh}/archive`, {}, 409);
    expect(gone.code).toBe('STOCK_HAS_ORDERS');
  });

  it('refuses goods that are not there', async () => {
    const c = await company();
    const id = await lot(c, 5);
    const refused = async (body: object, status: number) =>
      (await post(c.token, '/orders', body, status)).code;
    expect(await refused(draft(c, [id, 5.001]), 409)).toBe('STOCK_NOT_ENOUGH');
    // Two lines of one lot count together.
    expect(await refused(draft(c, [id, 3], [id, 3, 100]), 409)).toBe('STOCK_NOT_ENOUGH');
    expect(await refused(draft(c, [randomUUID(), 1]), 404)).toBe('STOCK_NOT_FOUND');
    expect(await refused({ ...draft(c, [id, 1]), customerId: randomUUID() }, 404)).toBe(
      'CUSTOMER_NOT_FOUND',
    );
    expect(await refused(draft(c, [id, 0.001, 1]), 409)).toBe('INVALID_TOTAL');
    await refused(draft(c, [id, 1, 0]), 400);
    await refused(draft(c), 400);

    const cost = { amount: 1, currency: 'EGP' };
    const perfume = { productId: c.perfume.id, ticketLegId: c.legId, quantity: 3, cost };
    const coming = await post(c.token, '/stock', perfume);
    expect(await refused(draft(c, [coming.id, 1]), 409)).toBe('STOCK_NOT_ARRIVED');
    await post(c.token, `/stock/${coming.id}/arrive`, { quantity: 3 }, 200);
    expect(await refused(draft(c, [coming.id, 1.5]), 400)).toBe('QUANTITY_NOT_WHOLE');
    // Nothing refused left a trace.
    expect((await get(c.token, '/orders')).meta.total).toBe(0);
    expect((await stockOf(c, id)).remaining).toBe(5);
  });

  it('never sells the same goods twice', async () => {
    const c = await company();
    const [a, b] = [await lot(c, 5), await lot(c, 5)];
    const send = (body: object) =>
      http()
        .post('/orders')
        .set({ Authorization: `Bearer ${c.token}` })
        .send(body);
    // The lots in both orders, which must not deadlock.
    const results = await Promise.all([
      send(draft(c, [a, 3], [b, 3])),
      send(draft(c, [b, 3], [a, 3])),
      send(draft(c, [a, 3], [b, 3])),
    ]);
    expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([201, 409, 409]);
    expect((await stockOf(c, a)).remaining).toBe(2);
    // And numbers do not collide.
    const more = await Promise.all([send(draft(c, [a, 1])), send(draft(c, [b, 1]))]);
    expect(more.map((r) => r.status)).toEqual([201, 201]);
    const { items } = await get(c.token, '/orders');
    expect(new Set(items.map((o: { number: number }) => o.number)).size).toBe(3);
  });

  it('changes until it is paid', async () => {
    const c = await company();
    const [a, b] = [await lot(c, 5), await lot(c, 5)];
    const { id } = await post(c.token, '/orders', draft(c, [a, 5]));
    const sami = await post(c.token, '/customers', { name: 'Sami' });
    const next = { ...draft(c, [a, 4], [b, 2, 10_000]), customerId: sami.id };
    const changed = await patch(c.token, `/orders/${id}`, next);
    expect(changed).toMatchObject({ number: 1, customer: { name: 'Sami' }, total: 100_000 });
    expect((await stockOf(c, a)).remaining).toBe(1);
    expect((await stockOf(c, b)).remaining).toBe(3);
    const tooMuch = await patch(c.token, `/orders/${id}`, draft(c, [a, 6]), 409);
    expect(tooMuch.code).toBe('STOCK_NOT_ENOUGH');
    expect((await get(c.token, `/orders/${id}`)).total).toBe(100_000);

    const paid = await post(c.token, `/orders/${id}/payments`, money(1));
    expect((await patch(c.token, `/orders/${id}`, next, 409)).code).toBe('ORDER_LOCKED');
    await post(c.token, `/payments/${paid.id}/void`, { reason: 'typo' }, 200);
    expect(await get(c.token, `/orders/${id}`)).toMatchObject({ status: 'unpaid', editable: true });
    await patch(c.token, `/orders/${id}`, next);
  });

  it('is paid in parts and in other currencies', async () => {
    const c = await company();
    const { id } = await post(c.token, '/orders', draft(c, [await lot(c, 5), 0.5]));
    const pay = (body: object, status = 201) =>
      post(c.token, `/orders/${id}/payments`, body, status);
    expect(await pay(money(4_000))).toMatchObject({
      kind: 'payment',
      shipment: null,
      order: { id, number: 1, customerName: 'Mona' },
      invoiceAmount: 4_000,
      baseAmount: 4_000,
    });
    expect(await get(c.token, `/orders/${id}`)).toMatchObject({
      status: 'partial',
      paid: 4_000,
      balance: 6_000,
      editable: false,
    });
    expect((await pay(money(6_001), 409)).code).toBe('OVERPAYMENT');
    expect((await pay(money(5_000, 'TRY'), 400)).code).toBe('RATE_REQUIRED');
    // 50.05 TRY at 1.2 is 60.06 EGP: within half a percent it settles the rest.
    const last = await pay(money(5_005, 'TRY', [TRY(1.2)]));
    expect(last).toMatchObject({ invoiceAmount: 6_000, baseAmount: 6_006, currency: 'TRY' });
    expect(await get(c.token, `/orders/${id}`)).toMatchObject({ status: 'paid', balance: 0 });
    expect((await pay(money(1), 409)).code).toBe('OVERPAYMENT');

    const list = await get(c.token, `/payments?orderId=${id}`);
    expect(list.meta.total).toBe(2);
    await post(c.token, `/payments/${last.id}/void`, { reason: 'Bounced' }, 200);
    const again = await post(c.token, `/payments/${last.id}/void`, { reason: 'x' }, 409);
    expect(again.code).toBe('PAYMENT_ALREADY_VOIDED');
    expect((await get(c.token, `/orders/${id}`)).status).toBe('partial');
  });

  it('takes part of it back, to the stock or as a loss, and gives the money back', async () => {
    const c = await company();
    const stock = await lot(c, 10);
    const order = await post(c.token, '/orders', draft(c, [stock, 5]));
    const path = `/orders/${order.id}`;
    const lineId = order.lines[0].id as string;
    await post(c.token, `${path}/payments`, money(100_000));
    const back = (quantity: number, outcome: string, status = 201) =>
      post(c.token, `${path}/returns`, { lines: [{ lineId, quantity }], outcome }, status);

    expect((await back(5.1, 'stock', 409)).code).toBe('RETURN_TOO_MUCH');
    const resold = await back(1, 'stock');
    expect(resold).toMatchObject({
      status: 'paid',
      total: 80_000,
      paid: 100_000,
      balance: -20_000,
      lines: [{ quantity: 5, returned: 1, amount: 80_000 }],
      returns: [{ productName: 'Biscuit', quantity: 1, outcome: 'stock', createdBy: 'Owner' }],
    });
    expect(await stockOf(c, stock)).toMatchObject({ sold: 4, remaining: 6, losses: [] });

    const spoiled = await back(0.5, 'expired');
    expect(spoiled).toMatchObject({ total: 70_000, balance: -30_000 });
    expect(await stockOf(c, stock)).toMatchObject({
      sold: 3.5,
      remaining: 6,
      losses: [{ quantity: 0.5, reason: 'expired' }],
    });

    const refund = (amount: number, status = 201) =>
      post(c.token, `${path}/refunds`, money(amount), status);
    expect((await refund(30_001, 409)).code).toBe('REFUND_TOO_MUCH');
    expect(await refund(30_000)).toMatchObject({ kind: 'refund', amount: 30_000 });
    expect(await get(c.token, path)).toMatchObject({ status: 'paid', paid: 70_000, balance: 0 });
    expect((await refund(1, 409)).code).toBe('REFUND_TOO_MUCH');

    // Entered by mistake: the goods are the customer's again, and so is their price.
    const undo = `${path}/returns/${spoiled.returns[1].id}/archive`;
    expect(await post(c.token, undo, {}, 200)).toMatchObject({
      status: 'partial',
      total: 80_000,
      balance: 10_000,
    });
    expect(await stockOf(c, stock)).toMatchObject({ sold: 4, remaining: 6, losses: [] });
    expect((await post(c.token, undo, {}, 404)).code).toBe('RETURN_NOT_FOUND');
  });

  it('is cancelled when all of it comes back', async () => {
    const c = await company();
    const stock = await lot(c, 5);
    const order = await post(c.token, '/orders', draft(c, [stock, 5]));
    const path = `/orders/${order.id}`;
    const payment = await post(c.token, `${path}/payments`, money(50_000));
    const lines = [{ lineId: order.lines[0].id, quantity: 5 }];
    const cancelled = await post(c.token, `${path}/returns`, { lines, outcome: 'stock' });
    expect(cancelled).toMatchObject({ status: 'cancelled', total: 0, balance: -50_000 });
    expect((await stockOf(c, stock)).remaining).toBe(5);
    expect((await post(c.token, `${path}/payments`, money(1), 409)).code).toBe('OVERPAYMENT');

    const refund = await post(c.token, `${path}/refunds`, money(50_000));
    expect(await get(c.token, path)).toMatchObject({ status: 'cancelled', paid: 0, balance: 0 });
    // The refund gave back that very payment.
    const refused = await post(c.token, `/payments/${payment.id}/void`, { reason: 'x' }, 409);
    expect(refused.code).toBe('ORDER_HAS_REFUNDS');
    await post(c.token, `/payments/${refund.id}/void`, { reason: 'x' }, 200);
    await post(c.token, `/payments/${payment.id}/void`, { reason: 'x' }, 200);

    // Somebody else bought it meanwhile, so the return stands.
    await post(c.token, '/orders', draft(c, [stock, 4]));
    const undo = `${path}/returns/${cancelled.returns[0].id}/archive`;
    expect((await post(c.token, undo, {}, 409)).code).toBe('STOCK_NOT_ENOUGH');
    expect((await get(c.token, path)).status).toBe('cancelled');
    expect((await stockOf(c, stock)).remaining).toBe(1);
  });

  it('puts returned goods in the stock when their loss was a mistake', async () => {
    const c = await company();
    const stock = await lot(c, 5);
    const order = await post(c.token, '/orders', draft(c, [stock, 5]));
    const lines = [{ lineId: order.lines[0].id, quantity: 2 }];
    await post(c.token, `/orders/${order.id}/returns`, { lines, outcome: 'damaged' });
    const [loss] = (await stockOf(c, stock)).losses;
    const found = await post(c.token, `/stock/${stock}/losses/${loss.id}/archive`, {}, 200);
    expect(found).toMatchObject({ sold: 3, remaining: 2 });
    const { returns } = await get(c.token, `/orders/${order.id}`);
    expect(returns).toMatchObject([{ quantity: 2, outcome: 'stock' }]);
    const undo = `/orders/${order.id}/returns/${returns[0].id}/archive`;
    await post(c.token, undo, {}, 200);
    expect(await stockOf(c, stock)).toMatchObject({ sold: 5, remaining: 0 });
  });

  it('lists by status, customer, name and number', async () => {
    const c = await company();
    const stock = await lot(c, 9);
    const sami = await post(c.token, '/customers', { name: 'Sami' });
    await post(c.token, '/orders', draft(c, [stock, 1]));
    const second = { ...draft(c, [stock, 1]), customerId: sami.id };
    const { id } = await post(c.token, '/orders', second);
    await post(c.token, `/orders/${id}/payments`, money(1));
    const numbers = async (query: string) =>
      (await get(c.token, `/orders?${query}`)).items.map((o: { number: number }) => o.number);
    expect(await numbers('sort=customer')).toEqual([1, 2]);
    expect(await numbers('status=partial')).toEqual([2]);
    expect(await numbers(`customerId=${c.customer.id}`)).toEqual([1]);
    expect(await numbers('q=sam')).toEqual([2]);
    expect(await numbers('q=%231')).toEqual([1]);
    await get(c.token, '/orders?status=lost', 400);
  });

  const tripOf = (c: Company) => get(c.token, `/reports/tickets/${c.ticket.id}`);

  it('counts what a ticket brought to the stock in its profit', async () => {
    const c = await company();
    const stock = await lot(c, 10, c.legId);
    const a = await post(c.token, '/orders', draft(c, [stock, 5]));
    const b = await post(c.token, '/orders', draft(c, [stock, 0.5]));
    // Nobody paid: the goods are neither a revenue nor a cost yet.
    expect(await tripOf(c)).toMatchObject({
      revenue: 0,
      stockCosts: 0,
      stockOpenCosts: 100_000,
      stockOpen: true,
      profit: -1_000,
      stock: [{ quantity: 10, sold: 0, lost: 0, open: 10, unpaid: 5.5 }],
    });

    await post(c.token, `/orders/${a.id}/payments`, money(40_000));
    expect(await tripOf(c)).toMatchObject({
      revenue: 100_000,
      collected: 40_000,
      stockRevenue: 100_000,
      stockCosts: 50_000,
      stockOpenCosts: 50_000,
      profit: 49_000,
    });
    expect((await get(c.token, '/reports/months')).items).toMatchObject([
      { month: '2030-03', open: 1, stockOpenCosts: 50_000, profit: 49_000 },
    ]);

    await post(c.token, `/orders/${b.id}/payments`, money(10_000));
    await post(c.token, `/stock/${stock}/losses`, { quantity: 4.5, reason: 'expired' });
    const final = {
      revenue: 110_000,
      collected: 50_000,
      stockCosts: 55_000,
      stockLosses: 45_000,
      stockOpenCosts: 0,
      goodsRevenue: 0,
      goodsCosts: 0,
      profit: 9_000,
    };
    expect(await tripOf(c)).toMatchObject({
      ...final,
      stockOpen: false,
      missing: [],
      stock: [
        {
          productName: 'Biscuit',
          unit: 'kg',
          quantity: 10,
          sold: 5.5,
          lost: 4.5,
          open: 0,
          unpaid: 0,
          revenue: 110_000,
          cost: 55_000,
          lostCost: 45_000,
        },
      ],
    });
    expect((await get(c.token, '/reports/months')).items).toMatchObject([{ ...final, open: 0 }]);
    expect((await get(c.token, '/reports/stock')).items).toEqual([]);
  });

  it('keeps the profit of stock without a ticket apart, by month of sale', async () => {
    const c = await company();
    const [old, fresh] = [await lot(c, 3), await lot(c, 5, c.legId)];
    // One order from both: each gets its own share of the money.
    const order = await post(c.token, '/orders', draft(c, [old, 1], [fresh, 2, 25_000]));
    await post(c.token, `/orders/${order.id}/payments`, money(35_000));
    await post(c.token, `/stock/${old}/losses`, { quantity: 0.5, reason: 'damaged' });
    const report = await get(c.token, '/reports/stock');
    const month = new Date().toISOString().slice(0, 7);
    const sale = { revenue: 20_000, collected: 10_000, costs: 10_000 };
    expect(report).toMatchObject({
      baseCurrency: 'EGP',
      items: [
        { month: '2030-04', ...sale, losses: 0, profit: 10_000, incomplete: 0 },
        { month, revenue: 0, collected: 0, costs: 0, losses: 5_000, profit: -5_000 },
      ],
      totals: { ...sale, losses: 5_000, profit: 5_000, openCosts: 15_000, incomplete: 0 },
      meta: { total: 2 },
    });
    expect(await tripOf(c)).toMatchObject({
      revenue: 50_000,
      collected: 25_000,
      stockCosts: 20_000,
      stockOpenCosts: 30_000,
    });

    const editor = await invite(c.token);
    await get(editor, '/reports/stock', 403);
    expect((await get((await company()).token, '/reports/stock')).totals.revenue).toBe(0);

    // A new company currency: old amounts have no rate towards it, and are not guessed.
    await owner.query(`UPDATE tenants SET base_currency = 'USD' WHERE id =
      (SELECT tenant_id FROM orders WHERE id = '${order.id}')`);
    expect(await get(c.token, '/reports/stock')).toMatchObject({
      items: [
        { revenue: 0, profit: 0, incomplete: 1 },
        { losses: 0, profit: 0, incomplete: 1 },
      ],
      totals: { profit: 0, openCosts: 0, incomplete: 1 },
    });
    expect(await tripOf(c)).toMatchObject({ profit: null, missing: ['NO_RATE'] });
  });

  it('values an order in another currency at its own payments and refunds', async () => {
    const c = await company();
    const stock = await lot(c, 5, c.legId);
    const body = { ...draft(c, [stock, 5, 10_000]), currency: 'TRY' };
    const order = await post(c.token, '/orders', body);
    const path = `/orders/${order.id}`;
    await post(c.token, `${path}/payments`, money(30_000, 'TRY', [TRY(1.2)]));
    // The rest is worth what was paid so far.
    expect(await tripOf(c)).toMatchObject({ revenue: 60_000, collected: 36_000 });
    await post(c.token, `${path}/payments`, money(20_000, 'TRY', [TRY(1.5)]));
    expect(await tripOf(c)).toMatchObject({ revenue: 66_000, collected: 66_000 });

    const lines = [{ lineId: order.lines[0].id, quantity: 1 }];
    await post(c.token, `${path}/returns`, { lines, outcome: 'expired' });
    expect(await tripOf(c)).toMatchObject({ revenue: 52_800, collected: 52_800 });
    await post(c.token, `${path}/refunds`, money(10_000, 'TRY', [TRY(1.6)]));
    expect(await tripOf(c)).toMatchObject({
      revenue: 50_000,
      collected: 50_000,
      stockCosts: 40_000,
      stockLosses: 10_000,
      stockOpen: false,
      profit: -1_000,
    });
  });

  it('loses no cent when a lot or an order is cut in parts', async () => {
    const c = await company();
    const cost = { amount: 100, currency: 'EGP' };
    const goods = { productId: c.biscuit.id, ticketLegId: c.legId, quantity: 1, cost };
    const { id } = await post(c.token, '/stock', goods);
    await post(c.token, `/stock/${id}/arrive`, { quantity: 1 }, 200);
    const parts = draft(c, [id, 0.333, 100], [id, 0.333, 101], [id, 0.334, 102]);
    const order = await post(c.token, '/orders', parts);
    await post(c.token, `/orders/${order.id}/payments`, money(50));
    expect(await tripOf(c)).toMatchObject({
      stockRevenue: order.total,
      collected: 50,
      stockCosts: 100,
      stockOpenCosts: 0,
    });
  });

  it('shows what orders owe on the dashboard, to owner and admin', async () => {
    const c = await company();
    const stock = await lot(c, 10);
    await post(c.token, '/orders', draft(c, [stock, 1]));
    await post(c.token, '/orders', { ...draft(c, [stock, 1]), currency: 'USD' });
    const partly = await post(c.token, '/orders', draft(c, [stock, 2]));
    await post(c.token, `/orders/${partly.id}/payments`, money(15_000));
    const paid = await post(c.token, '/orders', draft(c, [stock, 1]));
    await post(c.token, `/orders/${paid.id}/payments`, money(20_000));

    const dashboard = (token: string) => get(token, '/dashboard?today=2030-03-01');
    expect(await dashboard(c.token)).toMatchObject({
      payments: { unpaid: 0, partial: 0 },
      orders: {
        payments: { unpaid: 2, partial: 1 },
        owed: {
          unpaid: {
            amounts: [
              { currency: 'EGP', amount: 20_000 },
              { currency: 'USD', amount: 20_000 },
            ],
          },
          partial: { amounts: [{ currency: 'EGP', amount: 25_000 }] },
        },
      },
    });
    expect((await dashboard(await invite(c.token))).orders).toBeNull();
  });

  it('is for owner and admin, of the same company', async () => {
    const c = await company();
    const stock = await lot(c, 5);
    const order = await post(c.token, '/orders', draft(c, [stock, 1]));
    const path = `/orders/${order.id}`;
    const editor = await invite(c.token);
    await get(editor, '/orders', 403);
    await get(editor, path, 403);
    await post(editor, '/orders', draft(c, [stock, 1]), 403);
    await post(editor, `${path}/payments`, money(1), 403);
    await post(editor, `${path}/refunds`, money(1), 403);
    await http().get('/orders').expect(401);

    const other = await company();
    expect((await get(other.token, '/orders')).meta.total).toBe(0);
    await get(other.token, path, 404);
    await post(other.token, `${path}/payments`, money(1), 404);
    await post(other.token, '/orders', draft(c, [stock, 1]), 404);
    const theirs = { ...draft(c, [stock, 1]), customerId: other.customer.id };
    await post(other.token, '/orders', theirs, 404);
    const lines = [{ lineId: order.lines[0].id, quantity: 1 }];
    await post(other.token, `${path}/returns`, { lines, outcome: 'stock' }, 404);
  });

  it('lists payments of shipments and orders together, and keeps them apart', async () => {
    const c = await company();
    const goods = {
      currency: 'EGP',
      lines: [{ productId: c.perfume.id, quantity: 1, price: 5_000, cost: null }],
    };
    const shipment = await post(c.token, '/shipments', { ...c.shipment, goods });
    await post(c.token, `/shipments/${shipment.id}/payments`, money(5_000));
    const { id } = await post(c.token, '/orders', draft(c, [await lot(c, 1), 1]));
    await post(c.token, `/orders/${id}/payments`, money(20_000));
    const { items } = await get(c.token, '/payments?sort=created');
    expect(items).toMatchObject([
      { kind: 'payment', shipment: { id: shipment.id }, order: null },
      { kind: 'payment', shipment: null, order: { id } },
    ]);
    const price = await get(c.token, `/shipments/${shipment.id}/price`);
    expect(price).toMatchObject({ invoiceNumber: 1, paid: 5_000, balance: 0 });
  });
});
