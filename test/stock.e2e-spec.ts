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

describe('stock (e2e)', () => {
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

  type Method = 'get' | 'post' | 'patch' | 'put';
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

  const put = (t: string, path: string, body: object, status = 200) =>
    call(t, 'put', path, status, body);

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

  /** Ten kg bought at 100.00 a kg. */
  const tenKg = (c: { biscuit: { id: string } }, ticketLegId: string | null) => ({
    productId: c.biscuit.id,
    ticketLegId,
    quantity: 10,
    cost: { amount: 10_000, currency: 'EGP' },
    price: { amount: 20_000, currency: 'EGP' },
  });

  it('brings stock on a ticket, confirms what came and records what was lost', async () => {
    const c = await company();
    const lot = await post(c.token, '/stock', tenKg(c, c.legId));
    expect(lot).toMatchObject({
      product: { name: 'Biscuit' },
      unit: 'kg',
      ticket: { id: c.ticket.id, travelerName: 'Ahmed', flight: { flightNumber: 'TK690' } },
      state: 'on_way',
      quantity: 10,
      remaining: 10,
      weightKg: 10,
      cost: { amount: 10_000, baseAmount: 100_000, baseCurrency: 'EGP' },
      price: { amount: 20_000, currency: 'EGP' },
      losses: [],
      arrivedAt: null,
    });
    // It fills the bags like any shipment.
    expect((await get(c.token, `/tickets/${c.ticket.id}`)).legs[0].loadKg).toBe(10);
    expect((await get(c.token, `/flights/${c.flight.id}`)).loadKg).toBe(10);

    const loss = { quantity: 1, reason: 'expired' };
    const early = await post(c.token, `/stock/${lot.id}/losses`, loss, 409);
    expect(early.code).toBe('STOCK_NOT_ARRIVED');
    const more = await post(c.token, `/stock/${lot.id}/arrive`, { quantity: 10.5 }, 409);
    expect(more.code).toBe('STOCK_NOT_ENOUGH');
    const here = await post(c.token, `/stock/${lot.id}/arrive`, { quantity: 9.7 }, 200);
    expect(here).toMatchObject({
      state: 'available',
      quantity: 10,
      remaining: 9.7,
      losses: [{ quantity: 0.3, reason: 'missing', createdBy: 'Owner' }],
    });
    const again = await post(c.token, `/stock/${lot.id}/arrive`, { quantity: 9 }, 409);
    expect(again.code).toBe('STOCK_ALREADY_ARRIVED');

    const less = await post(c.token, `/stock/${lot.id}/losses`, { ...loss, note: 'Old' });
    expect(less.remaining).toBe(8.7);
    const tooMuch = { quantity: 8.701, reason: 'damaged' };
    expect((await post(c.token, `/stock/${lot.id}/losses`, tooMuch, 409)).code).toBe(
      'STOCK_NOT_ENOUGH',
    );
    const gone = await post(c.token, `/stock/${lot.id}/losses`, { ...tooMuch, quantity: 8.7 });
    expect(gone).toMatchObject({ remaining: 0, state: 'finished' });
    const undo = `/stock/${lot.id}/losses/${gone.losses[2].id}/archive`;
    expect(await post(c.token, undo, {}, 200)).toMatchObject({ remaining: 8.7 });
    await post(c.token, undo, {}, 404);
  });

  it('takes stock without a ticket, which is here already', async () => {
    const c = await company();
    const lot = await post(c.token, '/stock', {
      ...tenKg(c, null),
      quantity: 2.5,
      cost: { amount: 1_000, currency: 'TRY', rate: TRY(1.2) },
      price: null,
    });
    expect(lot).toMatchObject({
      ticket: null,
      state: 'available',
      remaining: 2.5,
      price: null,
      cost: { baseAmount: 3_000 },
    });
    const { rate } = await get(c.token, '/exchange-rates/latest?from=TRY&to=EGP');
    expect(rate).toMatchObject({ rate: 1.2 });
    const unrated = { ...tenKg(c, null), cost: { amount: 1, currency: 'USD' } };
    expect((await post(c.token, '/stock', unrated, 400)).code).toBe('RATE_REQUIRED');
    const { cost: _cost, ...free } = tenKg(c, null);
    await post(c.token, '/stock', free, 400);
  });

  it('counts pieces whole and kg in parts', async () => {
    const c = await company();
    const half = { ...tenKg(c, null), productId: c.perfume.id, quantity: 1.5 };
    expect((await post(c.token, '/stock', half, 400)).code).toBe('QUANTITY_NOT_WHOLE');
    const three = await post(c.token, '/stock', { ...half, quantity: 3, weightKg: 0.6 });
    expect(three).toMatchObject({ unit: 'unit', quantity: 3, weightKg: 0.6 });
    await post(c.token, '/stock', { ...tenKg(c, null), quantity: 0.0001 }, 400);
    await post(c.token, '/stock', { ...tenKg(c, null), quantity: 0 }, 400);
    // Changing how the product is counted leaves old stock alone.
    await patch(c.token, `/products/${c.perfume.id}`, { unit: 'kg' });
    expect((await get(c.token, `/stock?productId=${c.perfume.id}`)).items[0].unit).toBe('unit');
  });

  it('weighs what is here right now', async () => {
    const c = await company();
    const weight = () => get(c.token, '/stock/weight');
    expect(await weight()).toEqual({ weightKg: 0, unweighedPieces: 0 });
    const coming = await post(c.token, '/stock', tenKg(c, c.legId));
    expect(await weight()).toEqual({ weightKg: 0, unweighedPieces: 0 });
    await post(c.token, `/stock/${coming.id}/arrive`, { quantity: 9.5 }, 200);
    expect((await weight()).weightKg).toBe(9.5);

    // Three pieces of 0.2 kg, one of them lost, and two nobody weighed.
    const pieces = { ...tenKg(c, null), productId: c.perfume.id };
    const weighed = await post(c.token, '/stock', { ...pieces, quantity: 3, weightKg: 0.6 });
    await post(c.token, `/stock/${weighed.id}/losses`, { quantity: 1, reason: 'damaged' });
    const unknown = await post(c.token, '/stock', { ...pieces, quantity: 2 });
    expect(await weight()).toEqual({ weightKg: 9.9, unweighedPieces: 2 });
    await post(c.token, `/stock/${unknown.id}/archive`, {}, 204);

    // An order takes its goods at once.
    await post(c.token, '/orders', {
      customerId: c.customer.id,
      currency: 'EGP',
      lines: [{ stockLotId: coming.id, quantity: 4, price: 20_000 }],
    });
    expect(await weight()).toEqual({ weightKg: 5.9, unweighedPieces: 0 });
    expect((await get((await company()).token, '/stock/weight')).weightKg).toBe(0);
    await get(await invite(c.token), '/stock/weight', 403);
  });

  it('adds up what is here of each product', async () => {
    const c = await company();
    const products = (token = c.token) => get(token, '/stock/products');
    await post(c.token, '/stock', tenKg(c, c.legId)); // still on the way
    expect(await products()).toEqual([]);
    const first = await post(c.token, '/stock', tenKg(c, null));
    await post(c.token, `/stock/${first.id}/losses`, { quantity: 0.5, reason: 'expired' });
    await post(c.token, '/stock', {
      ...tenKg(c, null),
      cost: { amount: 12_000, currency: 'EGP' },
      price: null,
    });
    await post(c.token, '/stock', {
      ...tenKg(c, null),
      quantity: 1,
      cost: { amount: 1_000, currency: 'TRY', rate: TRY(1.2) },
      price: { amount: 25_000, currency: 'EGP' },
    });
    const gone = { ...tenKg(c, null), productId: c.perfume.id, quantity: 2, price: null };
    const lot = await post(c.token, '/stock', gone);
    const perfume = {
      id: c.perfume.id,
      name: 'Perfume',
      unit: 'unit',
      quantity: 2,
      cost: [{ currency: 'EGP', min: 10_000, max: 10_000 }],
      price: [],
    };
    const biscuit = {
      id: c.biscuit.id,
      name: 'Biscuit',
      unit: 'kg',
      quantity: 20.5,
      cost: [
        { currency: 'EGP', min: 10_000, max: 12_000 },
        { currency: 'TRY', min: 1_000, max: 1_000 },
      ],
      price: [{ currency: 'EGP', min: 20_000, max: 25_000 }],
    };
    expect(await products()).toEqual([biscuit, perfume]);
    await post(c.token, `/stock/${lot.id}/losses`, { quantity: 2, reason: 'damaged' });
    expect(await products()).toEqual([biscuit]);
    expect(await products((await company()).token)).toEqual([]);
    await get(await invite(c.token), '/stock/products', 403);
  });

  it('puts what is here on the dashboard, with its cost and suggested price', async () => {
    const c = await company();
    const stock = async (token = c.token) =>
      (await get(token, '/dashboard?today=2030-03-10')).stock;
    const coming = await post(c.token, '/stock', tenKg(c, c.legId));
    expect(await stock()).toMatchObject({ weightKg: 0, cost: [], price: [], unpriced: 0 });
    await post(c.token, `/stock/${coming.id}/arrive`, { quantity: 9.5 }, 200);
    await post(c.token, '/orders', {
      customerId: c.customer.id,
      currency: 'EGP',
      lines: [{ stockLotId: coming.id, quantity: 4, price: 30_000 }],
    });
    // Bought in another currency, of which a fifth is lost; sold in a third one.
    const foreign = await post(c.token, '/stock', {
      ...tenKg(c, null),
      cost: { amount: 1_000, currency: 'TRY', rate: TRY(1.2) },
      price: { amount: 500, currency: 'USD' },
    });
    await post(c.token, `/stock/${foreign.id}/losses`, { quantity: 2, reason: 'expired' });
    await post(c.token, '/stock', {
      ...tenKg(c, null),
      productId: c.perfume.id,
      quantity: 2,
      price: null,
    });
    // 5.5 kg at 100.00, 8 kg at 12.00 and 2 pieces at 100.00.
    expect(await stock()).toEqual({
      weightKg: 13.5,
      unweighedPieces: 2,
      cost: [{ currency: 'EGP', amount: 55_000 + 9_600 + 20_000 }],
      price: [
        { currency: 'EGP', amount: 110_000 },
        { currency: 'USD', amount: 4_000 },
      ],
      unpriced: 1,
    });
    expect(await stock(await invite(c.token))).toBeNull();
  });

  it('corrects and removes stock', async () => {
    const c = await company();
    const lot = await post(c.token, '/stock', tenKg(c, null));
    await post(c.token, `/stock/${lot.id}/losses`, { quantity: 4, reason: 'damaged' });
    const path = `/stock/${lot.id}`;
    expect((await patch(c.token, path, { quantity: 3 }, 409)).code).toBe('STOCK_NOT_ENOUGH');
    // The cost of a kg stays, the whole follows the quantity.
    expect(await patch(c.token, path, { quantity: 8 })).toMatchObject({
      remaining: 4,
      weightKg: 8,
      cost: { amount: 10_000, baseAmount: 80_000 },
    });
    const dearer = await patch(c.token, path, { cost: { amount: 11_000, currency: 'EGP' } });
    expect(dearer.cost.baseAmount).toBe(88_000);
    await patch(c.token, path, {}, 400);
    const refused = await post(c.token, `${path}/archive`, {}, 409);
    expect(refused.code).toBe('STOCK_HAS_LOSSES');
    await post(c.token, `${path}/losses/${dearer.losses[0].id}/archive`, {}, 200);
    await post(c.token, `${path}/archive`, {}, 204);
    expect((await get(c.token, '/stock')).meta.total).toBe(0);
    await patch(c.token, path, { quantity: 1 }, 404);
  });

  it('lists by state, ticket, product and name', async () => {
    const c = await company();
    await post(c.token, '/stock', tenKg(c, c.legId));
    const old = await post(c.token, '/stock', { ...tenKg(c, null), productId: c.perfume.id });
    const used = await post(c.token, '/stock', tenKg(c, null));
    await post(c.token, `/stock/${used.id}/losses`, { quantity: 10, reason: 'expired' });
    const total = async (query: string) =>
      (await get(c.token, `/stock?${query}`)).meta.total as number;
    expect(await total('')).toBe(3);
    expect(await total('state=on_way')).toBe(1);
    expect(await total('state=finished')).toBe(1);
    expect(await total(`ticketId=${c.ticket.id}`)).toBe(1);
    expect(await total(`productId=${c.biscuit.id}`)).toBe(2);
    const available = await get(c.token, '/stock?state=available&q=perf&sort=product');
    expect(available.items.map((l: { id: string }) => l.id)).toEqual([old.id]);
    const byName = await get(c.token, '/stock?sort=product&order=desc&limit=1');
    expect(byName).toMatchObject({ items: [{ id: old.id }], meta: { total: 3 } });
    await get(c.token, '/stock?state=lost', 400);
  });

  it('keeps the ticket and the flight while stock is on them', async () => {
    const c = await company();
    const lot = await post(c.token, '/stock', tenKg(c, c.legId));
    const { id: ticketId } = c.ticket;
    const archive = (path: string, status: number) => post(c.token, `${path}/archive`, {}, status);
    expect((await archive(`/tickets/${ticketId}`, 409)).code).toBe('TICKET_HAS_STOCK');
    expect((await archive(`/flights/${c.flight.id}`, 409)).code).toBe('FLIGHT_HAS_STOCK');
    const other = await post(c.token, '/flights', {
      airlineId: c.flight.airline.id,
      flightNumber: 'TK691',
      originCountry: 'TR',
      originCity: 'Istanbul',
      destinationCountry: 'EG',
      destinationCity: 'Cairo',
      departsAt: '2030-04-10T14:30',
      arrivesAt: '2030-04-10T15:45',
    });
    const legs = [{ flightId: other.id }];
    const refused = await patch(c.token, `/tickets/${ticketId}`, { legs }, 409);
    expect(refused.code).toBe('LEG_HAS_STOCK');
    await archive(`/stock/${lot.id}`, 204);
    await patch(c.token, `/tickets/${ticketId}`, { legs });
    await archive(`/tickets/${ticketId}`, 200);
    const closed = await get(c.token, `/tickets/${ticketId}`);
    const late = await post(c.token, '/stock', tenKg(c, closed.legs[0].id), 404);
    expect(late.code).toBe('LEG_NOT_FOUND');
  });

  it('never loses the same goods twice', async () => {
    const c = await company();
    const lot = await post(c.token, '/stock', tenKg(c, null));
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        http()
          .post(`/stock/${lot.id}/losses`)
          .set({ Authorization: `Bearer ${c.token}` })
          .send({ quantity: 6, reason: 'damaged' }),
      ),
    );
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([201, 409, 409]);
  });

  it('is for owner and admin, of the same company', async () => {
    const c = await company();
    const lot = await post(c.token, '/stock', tenKg(c, null));
    const editor = await invite(c.token);
    await get(editor, '/stock', 403);
    await post(editor, '/stock', tenKg(c, null), 403);
    await post(editor, `/stock/${lot.id}/losses`, { quantity: 1, reason: 'expired' }, 403);
    await http().get('/stock').expect(401);

    const other = await company();
    expect((await get(other.token, '/stock')).meta.total).toBe(0);
    await patch(other.token, `/stock/${lot.id}`, { quantity: 1 }, 404);
    await post(other.token, `/stock/${lot.id}/arrive`, { quantity: 1 }, 404);
    await post(other.token, '/stock', tenKg(c, null), 404);
    await post(other.token, '/stock', tenKg(other, c.legId), 404);
  });

  it('turns goods of a shipment into stock, all or part of them', async () => {
    const c = await company();
    const cost = { amount: 10_000, currency: 'EGP' };
    const s = await post(c.token, '/shipments', {
      ...c.shipment,
      goods: {
        currency: 'EGP',
        lines: [
          { productId: c.biscuit.id, quantity: 10, price: 20_000, cost },
          { productId: c.perfume.id, quantity: 3, weightKg: 0.5, price: 5_000 },
        ],
      },
    });
    const [biscuit, perfume] = s.goods as { id: string }[];
    const move = (goodsId: string, quantity: number, status = 201, token = c.token) =>
      post(token, `/shipments/${s.id}/goods/${goodsId}/to-stock`, { quantity }, status);
    const load = async () => (await get(c.token, `/tickets/${c.ticket.id}`)).legs[0].loadKg;

    // Paid goods stay until the payment is voided.
    const money = { amount: 100, currency: 'EGP', rates: [], paidOn: '2030-04-01' };
    const payment = await post(c.token, `/shipments/${s.id}/payments`, money);
    expect((await move(biscuit.id, 4, 409)).code).toBe('SHIPMENT_PRICE_LOCKED');
    await post(c.token, `/payments/${payment.id}/void`, { reason: 'Stock' }, 200);

    expect((await move(biscuit.id, 10.001, 409)).code).toBe('GOODS_NOT_ENOUGH');
    expect((await move(perfume.id, 1.5, 400)).code).toBe('QUANTITY_NOT_WHOLE');
    expect((await move(perfume.id, 1, 409)).code).toBe('GOODS_COST_MISSING');
    await move(randomUUID(), 1, 404);
    await move(biscuit.id, 4, 403, await invite(c.token));
    await move(biscuit.id, 4, 404, (await company()).token);
    expect((await get(c.token, '/stock')).meta.total).toBe(0);
    expect(await load()).toBe(10.5);

    const part = await move(biscuit.id, 4);
    expect(part.shipmentArchived).toBe(false);
    const [lot] = (await get(c.token, '/stock')).items;
    expect(lot).toMatchObject({
      id: part.stockId,
      product: { name: 'Biscuit' },
      ticket: { id: c.ticket.id },
      state: 'on_way',
      quantity: 4,
      remaining: 4,
      weightKg: 4,
      price: { amount: 20_000, currency: 'EGP' },
      cost: { amount: 10_000, baseAmount: 40_000 },
      createdAt: s.createdAt,
    });
    const left = await get(c.token, `/shipments/${s.id}`);
    expect(left).toMatchObject({ goods: [{ quantity: 6, weightKg: 6 }, { quantity: 3 }] });
    const { lines } = await get(c.token, `/shipments/${s.id}/goods-costs`);
    expect(lines[0].cost).toMatchObject({ amount: 10_000, baseAmount: 60_000 });

    // Once the shipment arrived, so did its goods. Weights are shared without losing a gram.
    await patch(c.token, `/shipments/${s.id}/status`, { status: 'arrived' });
    await put(c.token, `/shipments/${s.id}/goods/${perfume.id}/cost`, { cost });
    await move(perfume.id, 1);
    const [first] = (await get(c.token, `/stock?productId=${c.perfume.id}`)).items;
    expect(first).toMatchObject({ state: 'available', quantity: 1, weightKg: 0.17 });
    expect((await get(c.token, `/shipments/${s.id}`)).goods[1].weightKg).toBe(0.33);
    expect((await move(perfume.id, 2)).shipmentArchived).toBe(false);
    expect((await move(biscuit.id, 6)).shipmentArchived).toBe(true);
    expect(await get(c.token, `/shipments/${s.id}`)).toMatchObject({
      goods: [],
      goodsCurrency: null,
    });
    expect((await get(c.token, '/shipments')).meta.total).toBe(0);
    await move(biscuit.id, 1, 404);
    expect(await load()).toBe(10.5);
    // All of it is now what the ticket still has to sell: 10 kg and 3 pieces at 100.00.
    expect(await get(c.token, `/reports/tickets/${c.ticket.id}`)).toMatchObject({
      revenue: 0,
      stockOpenCosts: 130_000,
      profit: -1_000,
    });
  });

  it('never moves the same goods twice, and keeps a shipment that has costs', async () => {
    const c = await company();
    const line = { productId: c.biscuit.id, quantity: 5, price: 20_000 };
    const cost = { amount: 1_000, currency: 'TRY', rate: TRY(1.2) };
    const goods = { currency: 'EGP', lines: [{ ...line, cost }] };
    const s = await post(c.token, '/shipments', { ...c.shipment, goods });
    const customs = { label: 'Customs', amount: 100, currency: 'EGP' };
    await post(c.token, `/shipments/${s.id}/costs`, customs);
    const path = `/shipments/${s.id}/goods/${s.goods[0].id}/to-stock`;
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        http()
          .post(path)
          .set({ Authorization: `Bearer ${c.token}` })
          .send({ quantity: 5 }),
      ),
    );
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([201, 404, 404]);
    const { items } = await get(c.token, '/stock');
    expect(items).toMatchObject([{ quantity: 5, cost: { rate: TRY(1.2), baseAmount: 6_000 } }]);
    expect((await get(c.token, '/shipments')).meta.total).toBe(1);
  });

  it('puts old stock on a ticket, with what was sold and lost of it', async () => {
    const c = await company();
    const lot = await post(c.token, '/stock', tenKg(c, null));
    const order = await post(c.token, '/orders', {
      customerId: c.customer.id,
      currency: 'EGP',
      lines: [{ stockLotId: lot.id, quantity: 5, price: 20_000 }],
    });
    const money = { amount: 100_000, currency: 'EGP', rates: [], paidOn: '2030-04-01' };
    await post(c.token, `/orders/${order.id}/payments`, money);
    await post(c.token, `/stock/${lot.id}/losses`, { quantity: 1, reason: 'expired' });
    const loose = async () => (await get(c.token, '/reports/stock')).totals;
    const trip = () => get(c.token, `/reports/tickets/${c.ticket.id}`);
    expect(await loose()).toMatchObject({ profit: 40_000, openCosts: 40_000 });
    expect(await trip()).toMatchObject({ profit: -1_000, stock: [] });

    const link = (ticketLegId: string | null, status = 200, id = lot.id, token = c.token) =>
      put(token, `/stock/${id}/ticket`, { ticketLegId }, status);
    expect(await link(c.legId)).toMatchObject({
      ticket: { id: c.ticket.id, travelerName: 'Ahmed' },
      state: 'available',
      sold: 5,
      remaining: 4,
    });
    expect(await loose()).toMatchObject({ profit: 0, openCosts: 0 });
    expect(await trip()).toMatchObject({
      revenue: 100_000,
      stockCosts: 50_000,
      stockLosses: 10_000,
      stockOpenCosts: 40_000,
      profit: 39_000,
    });
    expect((await get(c.token, '/reports/months')).items).toMatchObject([{ month: '2030-03' }]);

    // It was another ticket after all.
    expect((await link(null)).ticket).toBeNull();
    expect(await loose()).toMatchObject({ profit: 40_000 });

    const coming = await post(c.token, '/stock', tenKg(c, c.legId));
    expect((await link(null, 409, coming.id)).code).toBe('STOCK_NOT_ARRIVED');
    const other = await company();
    expect((await link(other.legId, 404)).code).toBe('LEG_NOT_FOUND');
    await link(other.legId, 404, lot.id, other.token);
    await link(c.legId, 403, lot.id, await invite(c.token));
  });

  it('sells goods in kg inside a shipment, apart from the stock', async () => {
    const c = await company();
    const line = {
      productId: c.biscuit.id,
      quantity: 2.5,
      price: 20_001,
      cost: { amount: 10_000, currency: 'EGP' },
    };
    const s = await post(c.token, '/shipments', {
      ...c.shipment,
      goods: { currency: 'EGP', lines: [line] },
    });
    expect(s).toMatchObject({ weightKg: 2.5, price: { total: 50_003 } });
    expect(s.goods[0]).toMatchObject({ unit: 'kg', quantity: 2.5, weightKg: 2.5 });
    expect((await get(c.token, '/stock')).meta.total).toBe(0);

    const half = { ...line, productId: c.perfume.id };
    const goods = { currency: 'EGP', lines: [half] };
    const refused = await patch(c.token, `/shipments/${s.id}`, { goods }, 400);
    expect(refused.code).toBe('QUANTITY_NOT_WHOLE');

    await post(c.token, `/shipments/${s.id}/payments`, {
      amount: 50_003,
      currency: 'EGP',
      rates: [],
      paidOn: '2030-03-01',
    });
    const quote = await get(c.token, `/shipments/${s.id}/price`);
    expect(quote).toMatchObject({ locked: true, total: 50_003, balance: 0 });
    expect(quote.lines).toMatchObject([{ unit: 'kg', quantity: 2.5, amount: 50_003 }]);
    const trip = await get(c.token, `/reports/tickets/${c.ticket.id}`);
    expect(trip).toMatchObject({ revenue: 50_003, goodsCosts: 25_000, profit: 24_003 });
  });
});
