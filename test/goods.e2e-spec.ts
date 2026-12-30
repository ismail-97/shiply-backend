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

describe('goods bought and resold (e2e)', () => {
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

  /** A company in EGP with a paid-for ticket, a customer, a kg price of 5 EGP and biscuits. */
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
    const category = await post(token, '/categories', { name: 'Clothes' });
    const list = await post(token, '/price-lists', {
      name: 'Main',
      currency: 'EGP',
      isDefault: true,
    });
    await post(token, `/price-lists/${list.id}/versions`, {
      effectiveFrom: '2020-01-01',
      items: [{ categoryId: null, unit: 'kg', amount: 500 }],
    });
    const biscuit = await post(token, '/products', {
      name: 'Biscuit',
      cost: { amount: 1_000, currency: 'TRY' },
      price: { amount: 2_000, currency: 'EGP' },
      weightKg: 0.1,
    });
    const shipment = {
      customerId: customer.id as string,
      ticketLegId: ticket.legs[0].id as string,
    };
    return { token, ticket, customer, category, biscuit, shipment, list };
  }

  /** Ten biscuits bought for 10 TL and sold for 20 EGP each, 1 kg together. */
  const tenBiscuits = (productId: string) => ({
    productId,
    quantity: 10,
    weightKg: 1,
    price: 2_000,
    cost: { amount: 1_000, currency: 'TRY', rate: TRY(1.2) },
  });

  async function invite(token: string, assignee = true) {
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
    const members = await get(token, '/team/members?limit=100');
    const me = members.items.find((m: { email: string }) => m.email === email);
    return { token: res.body.accessToken as string, id: assignee ? (me.userId as string) : '' };
  }

  const pay = (token: string, id: string, amount: number) =>
    post(token, `/shipments/${id}/payments`, {
      amount,
      currency: 'EGP',
      rates: [],
      paidOn: '2030-03-01',
    });

  it('keeps a product list that never changes old shipments', async () => {
    const c = await company();
    expect(c.biscuit).toMatchObject({
      cost: { amount: 1_000, currency: 'TRY' },
      price: { amount: 2_000, currency: 'EGP' },
      weightKg: 0.1,
      archivedAt: null,
    });
    const bare = await post(c.token, '/products', { name: 'Tea' });
    expect(bare).toMatchObject({ cost: null, price: null, weightKg: null, archivedAt: null });
    const taken = await post(c.token, '/products', { name: 'BISCUIT' }, 409);
    expect(taken.code).toBe('NAME_TAKEN');

    const s = await post(c.token, '/shipments', {
      ...c.shipment,
      goods: { currency: 'EGP', lines: [tenBiscuits(c.biscuit.id)] },
    });
    const changed = await patch(c.token, `/products/${c.biscuit.id}`, {
      price: { amount: 9_900, currency: 'EGP' },
    });
    expect(changed).toMatchObject({ cost: { amount: 1_000 }, price: { amount: 9_900 } });
    expect((await get(c.token, `/shipments/${s.id}`)).goods[0].price).toBe(2_000);

    // Archived: stays on this line, cannot be picked anew.
    await post(c.token, `/products/${c.biscuit.id}/archive`, {}, 200);
    const [line] = s.goods;
    const same = { id: line.id, productId: c.biscuit.id, quantity: 12, price: 2_000 };
    await patch(c.token, `/shipments/${s.id}`, { goods: { currency: 'EGP', lines: [same] } });
    const other = await post(c.token, '/customers', { name: 'Sami' });
    const refused = await post(
      c.token,
      '/shipments',
      {
        ...c.shipment,
        customerId: other.id,
        goods: { currency: 'EGP', lines: [tenBiscuits(c.biscuit.id)] },
      },
      404,
    );
    expect(refused.code).toBe('PRODUCT_NOT_FOUND');
  });

  it('adds goods to the price and the weight, next to items by kg', async () => {
    const c = await company();
    const s = await post(c.token, '/shipments', {
      ...c.shipment,
      items: [{ categoryId: c.category.id, quantity: 1, weightKg: 3 }],
      goods: { currency: 'EGP', lines: [tenBiscuits(c.biscuit.id)] },
    });
    expect(s).toMatchObject({ weightKg: 4, goodsCurrency: 'EGP' });
    expect(s.leg.loadKg).toBe(4);
    expect(JSON.stringify(s)).not.toContain('cost');

    const quote = await get(c.token, `/shipments/${s.id}/price`);
    // 3 kg at 5.00, and 10 pieces at 20.00: their weight is not charged.
    expect(quote).toMatchObject({ currency: 'EGP', total: 21_500 });
    expect(quote.lines).toMatchObject([
      { kind: 'item', amount: 1_500 },
      { kind: 'goods', categoryName: 'Biscuit', quantity: 10, unitAmount: 2_000, amount: 20_000 },
    ]);
    const costs = await get(c.token, `/shipments/${s.id}/goods-costs`);
    expect(costs).toMatchObject({
      baseCurrency: 'EGP',
      lines: [{ cost: { amount: 1_000, currency: 'TRY', baseAmount: 12_000 } }],
    });
    // The rate is offered next time.
    const { rate } = await get(c.token, '/exchange-rates/latest?from=TRY&to=EGP');
    expect(rate).toMatchObject({ from: 'TRY', to: 'EGP', rate: 1.2 });
  });

  it('lists every shipment with the total of its price page', async () => {
    const c = await company();
    const { customerId, ticketLegId } = c.shipment;
    const items = [{ categoryId: c.category.id, quantity: 1, weightKg: 3 }];
    const goods = { currency: 'EGP', lines: [tenBiscuits(c.biscuit.id)] };
    const add = async (name: string, body: object) => {
      const customer = await post(c.token, '/customers', { name });
      return post(c.token, '/shipments', { customerId: customer.id, ticketLegId, ...body });
    };
    const both = await post(c.token, '/shipments', { ...c.shipment, items, goods });
    const byKg = await add('Kg', { items });
    const dollars = await add('Goods', { goods: { ...goods, currency: 'USD' } });
    const unpriced = await add('No price', { items, goods: { ...goods, currency: 'USD' } });
    const discounted = await add('Discount', { items });
    await put(c.token, `/shipments/${discounted.id}/pricing`, {
      adjustments: [{ label: 'Discount', amount: -100 }],
    });
    // A list of their own, whose newest version counts; the default still covers the others.
    const own = await add('Own list', { items });
    const list = await post(c.token, '/price-lists', { name: 'Own', currency: 'TRY' });
    for (const [effectiveFrom, amount] of [
      ['2020-01-01', 100],
      ['2021-01-01', 700],
      ['2999-01-01', 900],
    ])
      await post(c.token, `/price-lists/${list.id}/versions`, {
        effectiveFrom,
        items: [{ categoryId: null, unit: 'kg', amount }],
      });
    await put(c.token, `/price-lists/customers/${own.customer.id}`, { priceListId: list.id });
    const paid = await add('Paid', { items });
    await post(c.token, `/shipments/${paid.id}/payments`, {
      amount: 1_500,
      currency: 'EGP',
      paidOn: '2026-12-01',
    });
    await post(c.token, `/price-lists/${c.list.id}/versions`, {
      effectiveFrom: '2021-01-01',
      items: [{ categoryId: null, unit: 'kg', amount: 600 }],
    });

    const { items: rows } = await get(c.token, '/shipments?limit=100');
    const prices = new Map<string, unknown>(
      rows.map((r: { id: string; price: unknown }) => [r.id, r.price]),
    );
    expect(prices.get(both.id)).toEqual({ currency: 'EGP', total: 21_800 });
    expect(prices.get(byKg.id)).toEqual({ currency: 'EGP', total: 1_800 });
    expect(prices.get(dollars.id)).toEqual({ currency: 'USD', total: 20_000 });
    expect(prices.get(unpriced.id)).toEqual({ currency: 'USD', total: null });
    expect(prices.get(discounted.id)).toEqual({ currency: 'EGP', total: 1_700 });
    expect(prices.get(own.id)).toEqual({ currency: 'TRY', total: 2_100 });
    // Frozen by its payment before the price went up.
    expect(prices.get(paid.id)).toEqual({ currency: 'EGP', total: 1_500 });
    for (const r of rows) {
      const { currency, total } = await get(c.token, `/shipments/${r.id}/price`);
      expect(prices.get(r.id)).toEqual({ currency, total });
    }
    expect(customerId).toBe(both.customer.id);
  });

  it('needs a rate for a cost in another currency', async () => {
    const c = await company();
    const line = { ...tenBiscuits(c.biscuit.id), cost: { amount: 1_000, currency: 'TRY' } };
    const refused = await post(
      c.token,
      '/shipments',
      { ...c.shipment, goods: { currency: 'EGP', lines: [line] } },
      400,
    );
    expect(refused.code).toBe('RATE_REQUIRED');
  });

  it('gives a shipment one currency', async () => {
    const c = await company();
    expect(
      await get(c.token, `/shipments/price-currency?customerId=${c.shipment.customerId}`),
    ).toEqual({ currency: 'EGP', baseCurrency: 'EGP' });
    const usd = await post(c.token, '/price-lists', { name: 'Dollars', currency: 'USD' });
    await put(c.token, `/price-lists/customers/${c.shipment.customerId}`, { priceListId: usd.id });
    const theirs = `/shipments/price-currency?customerId=${c.shipment.customerId}`;
    expect(await get(c.token, theirs)).toEqual({ currency: 'USD', baseCurrency: 'EGP' });
    expect((await get(c.token, '/shipments/price-currency')).currency).toBe('EGP');
    await put(c.token, `/price-lists/customers/${c.shipment.customerId}`, { priceListId: null });
    const s = await post(c.token, '/shipments', {
      ...c.shipment,
      goods: { currency: 'USD', lines: [tenBiscuits(c.biscuit.id)] },
    });
    expect(await get(c.token, `/shipments/${s.id}/price`)).toMatchObject({
      currency: 'USD',
      total: 20_000,
    });
    const discount = { adjustments: [{ label: 'Discount', amount: -100 }] };
    const path = `/shipments/${s.id}/pricing`;
    const refused = await put(c.token, path, { ...discount, currency: 'EGP' }, 409);
    expect(refused.code).toBe('GOODS_CURRENCY_MISMATCH');
    expect((await put(c.token, path, discount)).total).toBe(19_900);
    // And the other way round.
    const lines = [{ ...tenBiscuits(c.biscuit.id), id: s.goods[0].id }];
    await patch(c.token, `/shipments/${s.id}`, { goods: { currency: 'EGP', lines } }, 409);
    // Without goods the price lists decide again.
    await put(c.token, path, {});
    const empty = await patch(c.token, `/shipments/${s.id}`, {
      goods: { currency: 'USD', lines: [] },
    });
    expect(empty).toMatchObject({ goods: [], goodsCurrency: null });
    expect((await get(c.token, `/shipments/${s.id}/price`)).currency).toBe('EGP');
  });

  it('counts the cost in the profit from the first payment, and flags a missing one', async () => {
    const c = await company();
    const s = await post(c.token, '/shipments', {
      ...c.shipment,
      goods: {
        currency: 'EGP',
        lines: [tenBiscuits(c.biscuit.id), { productId: c.biscuit.id, quantity: 1, price: 1_000 }],
      },
    });
    const trip = async () => (await get(c.token, '/reports/tickets')).items[0];
    expect(await trip()).toMatchObject({ goodsCosts: 0, profit: -1_000, missing: [] });

    await pay(c.token, s.id, 5_000);
    expect(await trip()).toMatchObject({
      revenue: 21_000,
      goodsCosts: 12_000,
      profit: null,
      missing: ['NO_GOODS_COST'],
    });

    // Quantities and prices are fixed now; the cost can still be put right.
    const lines = [{ productId: c.biscuit.id, quantity: 1, price: 1 }];
    const locked = await patch(
      c.token,
      `/shipments/${s.id}`,
      { goods: { currency: 'EGP', lines } },
      409,
    );
    expect(locked.code).toBe('SHIPMENT_PRICE_LOCKED');
    const costs = await put(c.token, `/shipments/${s.id}/goods/${s.goods[1].id}/cost`, {
      cost: { amount: 500, currency: 'EGP' },
    });
    expect(costs.lines[1].cost).toMatchObject({ baseAmount: 500, rate: null });
    // 210.00 for the customer, minus 120.00 and 5.00 for the goods, minus the 10.00 ticket.
    expect(await trip()).toMatchObject({ goodsCosts: 12_500, profit: 7_500, missing: [] });
    const [month] = (await get(c.token, '/reports/months')).items;
    expect(month).toMatchObject({ goodsCosts: 12_500, profit: 7_500 });

    // The invoice keeps its copy, goods included.
    const quote = await get(c.token, `/shipments/${s.id}/price`);
    expect(quote).toMatchObject({ locked: true, total: 21_000 });
    expect(quote.lines[1]).toMatchObject({ kind: 'goods', weightKg: null, amount: 1_000 });

    await patch(c.token, '/settings', { baseCurrency: 'USD' });
    expect((await trip()).missing).toContain('NO_RATE');
  });

  it('hides costs from editors, who cannot wipe them either', async () => {
    const c = await company();
    const editor = await invite(c.token);
    const s = await post(c.token, '/shipments', {
      ...c.shipment,
      assigneeIds: [editor.id],
      goods: { currency: 'EGP', lines: [tenBiscuits(c.biscuit.id)] },
    });

    const { items } = await get(editor.token, '/products');
    expect(items[0]).toMatchObject({ name: 'Biscuit', price: { amount: 2_000 } });
    expect(items[0]).not.toHaveProperty('cost');
    await post(editor.token, '/products', { name: 'Tea' }, 403);
    await get(editor.token, `/shipments/${s.id}/goods-costs`, 403);
    const costPath = `/shipments/${s.id}/goods/${s.goods[0].id}/cost`;
    await put(editor.token, costPath, { cost: null }, 403);

    const withCost = [{ ...tenBiscuits(c.biscuit.id), id: s.goods[0].id }];
    const path = `/shipments/${s.id}`;
    const goods = (lines: object[]) => ({ goods: { currency: 'EGP', lines } });
    const refused = await patch(editor.token, path, goods(withCost), 403);
    expect(refused.code).toBe('MONEY_NOT_ALLOWED');

    // Twice as many: the cost of a piece stays and the line's total follows.
    const { cost: _cost, ...plain } = withCost[0];
    const added = { productId: c.biscuit.id, quantity: 1, price: 2_500 };
    await patch(editor.token, path, goods([{ ...plain, quantity: 20 }, added]));
    const costs = await get(c.token, `/shipments/${s.id}/goods-costs`);
    expect(costs.lines).toMatchObject([
      { id: s.goods[0].id, cost: { amount: 1_000, baseAmount: 24_000 } },
      { cost: null },
    ]);
  });

  it('keeps companies apart', async () => {
    const a = await company();
    const b = await company();
    const s = await post(a.token, '/shipments', {
      ...a.shipment,
      goods: { currency: 'EGP', lines: [tenBiscuits(a.biscuit.id)] },
    });
    await get(b.token, `/shipments/${s.id}/goods-costs`, 404);
    await put(b.token, `/shipments/${s.id}/goods/${s.goods[0].id}/cost`, { cost: null }, 404);
    await patch(b.token, `/products/${a.biscuit.id}`, { name: 'Mine' }, 404);
    const foreign = {
      ...b.shipment,
      goods: { currency: 'EGP', lines: [tenBiscuits(a.biscuit.id)] },
    };
    expect((await post(b.token, '/shipments', foreign, 404)).code).toBe('PRODUCT_NOT_FOUND');
    // Another shipment's line cannot be taken over by its id.
    const taken = { ...tenBiscuits(b.biscuit.id), id: s.goods[0].id };
    const own = { ...b.shipment, goods: { currency: 'EGP', lines: [taken] } };
    expect((await post(b.token, '/shipments', own, 404)).code).toBe('GOODS_NOT_FOUND');
  });
});
