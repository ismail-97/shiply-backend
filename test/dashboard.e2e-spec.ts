import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { Sequelize } from 'sequelize-typescript';
import { FakeMail, closeAll, resetDatabase, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);

describe('dashboard (e2e)', () => {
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
  const get = async (token: string, path: string, status = 200) =>
    (await http().get(path).set(as(token)).expect(status)).body;

  async function signUp() {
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
    return login.body.accessToken as string;
  }

  /** A company with four flights (8th to 11th of March 2030); the 11th carries a ticket and shipments. */
  async function company() {
    const token = await signUp();
    const airline = await post(token, '/airlines', { name: 'Turkish' });
    const flightOn = (day: string, number: string, [from, to] = ['TR', 'EG']) =>
      post(token, '/flights', {
        airlineId: airline.id,
        flightNumber: number,
        originCountry: from,
        originCity: 'Istanbul',
        destinationCountry: to,
        destinationCity: 'Cairo',
        departsAt: `2030-03-${day}T14:30`,
        arrivesAt: `2030-03-${day}T15:45`,
      });
    const flights = {
      d8: await flightOn('08', 'TK108'),
      d9: await flightOn('09', 'TK109'),
      d10: await flightOn('10', 'TK110'),
      d11: await flightOn('11', 'TK111'),
    };
    const traveler = await post(token, '/travelers', { name: `Ahmed ${uniq()}` });
    const types = (await get(token, '/baggage-types')).items as { id: string; name: string }[];
    const ticket = await post(token, '/tickets', {
      travelerId: traveler.id,
      legs: [
        {
          flightId: flights.d11.id,
          baggage: [
            {
              baggageTypeId: types.find((t) => t.name === 'Big')!.id,
              piecesTotal: 2,
              piecesMine: 2,
              maxWeightKg: 23,
              emptyWeightKg: 4.5,
            },
          ],
        },
      ],
    });
    const category = await post(token, '/categories', { name: 'Clothes' });
    // One shipment per customer per leg, so every shipment gets its own customer.
    const shipment = async () => {
      const customer = await post(token, '/customers', {
        name: `Mona ${uniq()}`,
        phones: [{ number: '+201000000000' }],
        addresses: [{ countryCode: 'EG', city: 'Cairo', line: '1 Nile St' }],
      });
      return post(token, '/shipments', {
        customerId: customer.id,
        ticketLegId: ticket.legs[0].id,
        addressId: customer.addresses[0].id,
        phoneId: customer.phones[0].id,
        items: [{ categoryId: category.id, description: 'Shirts', quantity: 1, weightKg: 5 }],
      });
    };
    return { token, flights, flightOn, shipment };
  }

  const dashboard = (token: string, today = '2030-03-10') =>
    get(token, `/dashboard?today=${today}`);

  it('splits flights at today: today and later ahead, the previous ones behind', async () => {
    const c = await company();
    const view = await dashboard(c.token);
    expect(view.soon.map((f: { flightNumber: string }) => f.flightNumber)).toEqual([
      'TK110',
      'TK111',
    ]);
    // Newest first, and only the ones before today.
    expect(view.recent.map((f: { flightNumber: string }) => f.flightNumber)).toEqual([
      'TK109',
      'TK108',
    ]);
    expect(view.soon[0]).toMatchObject({
      airlineName: 'Turkish',
      originCity: 'Istanbul',
      destinationCity: 'Cairo',
      departsAt: '2030-03-10T14:30',
      travelers: 0,
      shipments: 0,
    });
  });

  it('lists at most ten flights each way on each side of today', async () => {
    const c = await company();
    for (let day = 12; day <= 22; day++) await c.flightOn(String(day), `TK2${day}`);
    // Fifteen flights between the 8th and the 22nd of March 2030.
    const before = await dashboard(c.token, '2030-03-01');
    expect(before.soon).toHaveLength(10);
    expect(before.soon[0].flightNumber).toBe('TK108'); // soonest first
    expect(before.recent).toEqual([]);
    const after = await dashboard(c.token, '2030-04-01');
    expect(after.soon).toEqual([]);
    expect(after.recent).toHaveLength(10);
    expect(after.recent[0].flightNumber).toBe('TK222'); // newest first

    // The way back has its own ten, however many leave before it.
    await c.flightOn('25', 'TK325', ['EG', 'TR']);
    const both = (await dashboard(c.token, '2030-03-01')).soon;
    expect(both).toHaveLength(11);
    expect(both[10]).toMatchObject({
      flightNumber: 'TK325',
      originCountry: 'EG',
      destinationCountry: 'TR',
    });
    expect((await dashboard(c.token, '2030-04-01')).recent[0].flightNumber).toBe('TK325');
  });

  it('reports load, capacity and shipments for a flight', async () => {
    const c = await company();
    await c.shipment();
    await c.shipment();
    const view = await dashboard(c.token);
    const flight = view.soon.find((f: { flightNumber: string }) => f.flightNumber === 'TK111');
    expect(flight).toMatchObject({ travelers: 1, shipments: 2, loadKg: 10 });
    expect(flight.capacityKg).toBeGreaterThan(0);
  });

  it('counts shipments per stage, without delivered or archived ones', async () => {
    const c = await company();
    const [, b, d, e, f] = [
      await c.shipment(),
      await c.shipment(),
      await c.shipment(),
      await c.shipment(),
      await c.shipment(),
    ];
    const setStatus = (id: string, status: string) =>
      owner.query('UPDATE shipments SET status = :status WHERE id = :id', {
        replacements: { id, status },
      });
    await setStatus(b.id, 'prepared');
    await setStatus(d.id, 'on_way');
    await setStatus(e.id, 'delivered');
    await http().post(`/shipments/${f.id}/archive`).set(as(c.token)).expect(200);

    const view = await dashboard(c.token);
    expect(view.byStatus).toEqual({
      drafted: 1,
      prepared: 1,
      on_way: 1,
      arrived: 0,
      ready_to_deliver: 0,
    });
  });

  it('counts unpaid shipments once past the draft, and all partly paid ones', async () => {
    const c = await company();
    const [a, b, d] = [await c.shipment(), await c.shipment(), await c.shipment()];
    await c.shipment(); // unpaid, still a draft
    const e = await c.shipment();
    await owner.query(`UPDATE shipments SET status = 'prepared' WHERE id = :id`, {
      replacements: { id: e.id },
    });
    await owner.query(`UPDATE shipments SET payment_status = 'partial' WHERE id = :id`, {
      replacements: { id: b.id },
    });
    await owner.query(`UPDATE shipments SET payment_status = 'paid' WHERE id = :id`, {
      replacements: { id: d.id },
    });
    await http().post(`/shipments/${a.id}/archive`).set(as(c.token)).expect(200);

    const view = await dashboard(c.token);
    // a is archived, b is partial, d is paid, the fourth is a draft, and e is unpaid.
    expect(view.payments).toEqual({ unpaid: 1, partial: 1 });
  });

  it('adds up what is still owed, per currency', async () => {
    const c = await company();
    const priced = async (amount: number | null, currency = 'EGP') => {
      const s = await c.shipment();
      await owner.query(`UPDATE shipments SET status = 'prepared' WHERE id = :id`, {
        replacements: { id: s.id },
      });
      if (amount !== null)
        await http()
          .put(`/shipments/${s.id}/pricing`)
          .set(as(c.token))
          .send({
            currency,
            overrides: [{ categoryId: s.items[0].categoryId, unit: 'unit', amount }],
          })
          .expect(200);
      return s.id as string;
    };
    const pay = (id: string, amount: number) =>
      post(c.token, `/shipments/${id}/payments`, {
        amount,
        currency: 'EGP',
        rates: [],
        paidOn: '2030-03-01',
      });
    const first = await priced(10_000);
    await priced(5_000);
    await priced(3_000, 'USD');
    await priced(null);
    const partly = await priced(8_000);
    await pay(partly, 2_000);
    await pay(await priced(7_000), 7_000);
    await post(c.token, `/shipments/${first}/costs`, {
      label: 'Taxi',
      amount: 500,
      currency: 'EGP',
    });

    const view = await dashboard(c.token);
    expect(view.payments).toEqual({ unpaid: 4, partial: 1 });
    expect(view.owed).toEqual({
      unpaid: {
        amounts: [
          { currency: 'EGP', amount: 15_500 },
          { currency: 'USD', amount: 3_000 },
        ],
        unpriced: 1,
      },
      partial: { amounts: [{ currency: 'EGP', amount: 6_000 }], unpriced: 0 },
    });
  });

  it('never shows another company data', async () => {
    const mine = await company();
    await mine.shipment();
    const other = await signUp();
    const view = await dashboard(other);
    expect(view).toEqual({
      soon: [],
      recent: [],
      byStatus: { drafted: 0, prepared: 0, on_way: 0, arrived: 0, ready_to_deliver: 0 },
      payments: { unpaid: 0, partial: 0 },
      owed: { unpaid: { amounts: [], unpriced: 0 }, partial: { amounts: [], unpriced: 0 } },
      orders: {
        payments: { unpaid: 0, partial: 0 },
        owed: { unpaid: { amounts: [], unpriced: 0 }, partial: { amounts: [], unpriced: 0 } },
      },
      stock: { weightKg: 0, unweighedPieces: 0, cost: [], price: [], unpriced: 0 },
    });
  });

  it('rejects a missing or malformed date and anonymous callers', async () => {
    const token = await signUp();
    await get(token, '/dashboard', 400);
    await get(token, '/dashboard?today=2030-02-31', 400);
    await get(token, '/dashboard?today=tomorrow', 400);
    await http().get('/dashboard?today=2030-03-10').expect(401);
  });
});
