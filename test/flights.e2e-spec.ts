import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { QueryTypes } from 'sequelize';
import type { Sequelize } from 'sequelize-typescript';
import request from 'supertest';
import { FakeMail, closeAll, resetDatabase, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);

describe('flights and tickets (e2e)', () => {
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

  const flightBody = (airlineId: string, over: object = {}) => ({
    airlineId,
    flightNumber: 'tk 690',
    originCountry: 'tr',
    originCity: 'Istanbul',
    originAirport: 'ist',
    destinationCountry: 'EG',
    destinationCity: 'Cairo',
    destinationAirport: 'CAI',
    departsAt: '2030-03-10T14:30',
    arrivesAt: '2030-03-10T15:45',
    ...over,
  });

  const bags = (typeId: string, mine = 2) => [
    {
      baggageTypeId: typeId,
      piecesTotal: 2,
      piecesMine: mine,
      maxWeightKg: 23,
      emptyWeightKg: 4.5,
    },
  ];

  describe('flights', () => {
    it('creates a flight, normalising codes and keeping the local times as typed', async () => {
      const c = await company();
      const flight = await post(c.token, '/flights', flightBody(c.airlineId));
      expect(flight).toMatchObject({
        flightNumber: 'TK690',
        originCountry: 'TR',
        originAirport: 'IST',
        departsAt: '2030-03-10T14:30',
        arrivesAt: '2030-03-10T15:45',
        travelers: 0,
        capacityKg: 0,
        airline: { name: 'Turkish' },
      });
    });

    it('rejects bad input, duplicates and unknown countries', async () => {
      const c = await company();
      await post(
        c.token,
        '/flights',
        flightBody(c.airlineId, { departsAt: '2030-02-31T10:00' }),
        400,
      );
      await post(c.token, '/flights', flightBody(c.airlineId, { originAirport: 'ISTA' }), 400);
      const late = await post(
        c.token,
        '/flights',
        flightBody(c.airlineId, { arrivesAt: '2030-03-09T10:00' }),
        400,
      );
      expect(late.code).toBe('INVALID_FLIGHT_TIMES');
      const nowhere = await post(
        c.token,
        '/flights',
        flightBody(c.airlineId, { originCountry: 'ZZ' }),
        400,
      );
      expect(nowhere.code).toBe('UNKNOWN_COUNTRY');
      await post(c.token, '/flights', flightBody(c.airlineId));
      const again = await post(c.token, '/flights', flightBody(c.airlineId), 409);
      expect(again.code).toBe('FLIGHT_EXISTS');
    });

    it('filters upcoming and past, and searches by city', async () => {
      const c = await company();
      await post(c.token, '/flights', flightBody(c.airlineId));
      await post(
        c.token,
        '/flights',
        flightBody(c.airlineId, {
          departsAt: '2020-01-01T10:00',
          arrivesAt: '2020-01-01T12:00',
          destinationCity: 'Alexandria',
        }),
      );
      expect((await get(c.token, '/flights?when=upcoming')).meta.total).toBe(1);
      expect((await get(c.token, '/flights?when=past')).meta.total).toBe(1);
      expect((await get(c.token, '/flights?q=alex')).meta.total).toBe(1);
    });
  });

  describe('tickets', () => {
    async function withFlights() {
      const c = await company();
      const out = await post(c.token, '/flights', flightBody(c.airlineId));
      const back = await post(
        c.token,
        '/flights',
        flightBody(c.airlineId, {
          flightNumber: 'TK691',
          originCountry: 'EG',
          originCity: 'Cairo',
          destinationCountry: 'TR',
          destinationCity: 'Istanbul',
          departsAt: '2030-03-20T09:00',
          arrivesAt: '2030-03-20T12:00',
        }),
      );
      return { ...c, out: out.id as string, back: back.id as string };
    }

    it('books a round trip, orders legs by departure and totals the capacity', async () => {
      const c = await withFlights();
      const ticket = await post(c.token, '/tickets', {
        travelerId: c.travelerId,
        costAmount: 1_250_000,
        costCurrency: 'EGP',
        paidShareAmount: 600_000,
        legs: [{ flightId: c.back }, { flightId: c.out, baggage: bags(c.big.id) }],
      });
      expect(ticket.legs.map((l: { flight: { id: string } }) => l.flight.id)).toEqual([
        c.out,
        c.back,
      ]);
      expect(ticket.legs[0].capacityKg).toBe(37);
      expect(ticket).toMatchObject({ costAmount: 1_250_000, paidShareAmount: 600_000 });

      const flight = await get(c.token, `/flights/${c.out}`);
      expect(flight).toMatchObject({ travelers: 1, piecesMine: 2, capacityKg: 37 });
      expect((await get(c.token, `/tickets?flightId=${c.out}`)).meta.total).toBe(1);
      expect((await get(c.token, `/tickets?q=Ahmed`)).meta.total).toBe(1);
    });

    it('leaves archived tickets out of the flight totals', async () => {
      const c = await withFlights();
      const ticket = await post(c.token, '/tickets', {
        travelerId: c.travelerId,
        legs: [{ flightId: c.out, baggage: bags(c.big.id) }],
      });
      await post(c.token, `/tickets/${ticket.id}/archive`, {}, 200);
      expect(await get(c.token, `/flights/${c.out}`)).toMatchObject({ travelers: 0 });
    });

    it('allows one seat per traveler per flight, also when unarchiving', async () => {
      const c = await withFlights();
      const body = { travelerId: c.travelerId, legs: [{ flightId: c.out }] };
      const first = await post(c.token, '/tickets', body);
      const second = await post(c.token, '/tickets', body, 409);
      expect(second.code).toBe('FLIGHT_ALREADY_BOOKED');
      await post(c.token, `/tickets/${first.id}/archive`, {}, 200);
      await post(c.token, '/tickets', body);
      await post(c.token, `/tickets/${first.id}/unarchive`, {}, 409);
    });

    it('keeps leg ids when a leg is edited or moved to another flight', async () => {
      const c = await withFlights();
      const ticket = await post(c.token, '/tickets', {
        travelerId: c.travelerId,
        legs: [{ flightId: c.out, baggage: bags(c.big.id) }],
      });
      const legId = ticket.legs[0].id as string;
      const moved = await http()
        .patch(`/tickets/${ticket.id}`)
        .set(as(c.token))
        .send({ legs: [{ id: legId, flightId: c.back, baggage: bags(c.big.id, 1) }] })
        .expect(200);
      expect(moved.body.legs).toHaveLength(1);
      expect(moved.body.legs[0]).toMatchObject({ id: legId, capacityKg: 18.5 });
    });

    it('validates legs, baggage and cost', async () => {
      const c = await withFlights();
      const base = { travelerId: c.travelerId };
      await post(c.token, '/tickets', { ...base, legs: [] }, 400);
      await post(
        c.token,
        '/tickets',
        { ...base, legs: [{ flightId: c.out }, { flightId: c.out }] },
        400,
      );
      await post(
        c.token,
        '/tickets',
        { ...base, legs: [{ flightId: c.out, baggage: bags(c.big.id, 3) }] },
        400,
      );
      const half = await post(
        c.token,
        '/tickets',
        { ...base, costAmount: 100, legs: [{ flightId: c.out }] },
        400,
      );
      expect(half.code).toBe('INVALID_TICKET_COST');

      const cost = { costAmount: 100, costCurrency: 'EGP' };
      const over = await post(
        c.token,
        '/tickets',
        { ...base, ...cost, paidShareAmount: 101, legs: [{ flightId: c.out }] },
        400,
      );
      expect(over.code).toBe('INVALID_PAID_SHARE');
      const ticket = await post(c.token, '/tickets', {
        ...base,
        ...cost,
        paidShareAmount: 100,
        legs: [{ flightId: c.out }],
      });
      // Lowering the cost below our share is refused too.
      const lowered = await http()
        .patch('/tickets/' + ticket.id)
        .set(as(c.token))
        .send({ costAmount: 50 })
        .expect(400);
      expect(lowered.body.code).toBe('INVALID_PAID_SHARE');
    });

    it('refuses archived flights for new legs', async () => {
      const c = await withFlights();
      await post(c.token, `/flights/${c.out}/archive`, {}, 200);
      const res = await post(
        c.token,
        '/tickets',
        { travelerId: c.travelerId, legs: [{ flightId: c.out }] },
        404,
      );
      expect(res.code).toBe('FLIGHT_NOT_FOUND');
    });

    it('lets an editor book but never see or set money, and keeps the cost on their edits', async () => {
      const c = await withFlights();
      const ed = await editor(c.token);
      const mine = await post(c.token, '/tickets', {
        travelerId: c.travelerId,
        costAmount: 500,
        costCurrency: 'USD',
        costRate: { from: 'USD', to: 'EGP', rate: 50 },
        legs: [{ flightId: c.out }],
      });
      const seen = await get(ed, `/tickets/${mine.id}`);
      expect(seen).not.toHaveProperty('costAmount');
      expect(seen).not.toHaveProperty('paidShareAmount');
      expect((await get(ed, '/tickets')).items[0]).not.toHaveProperty('costCurrency');

      const edited = await http()
        .patch(`/tickets/${mine.id}`)
        .set(as(ed))
        .send({ bookingRef: 'ABC123' })
        .expect(200);
      expect(edited.body).not.toHaveProperty('costAmount');
      expect((await get(c.token, `/tickets/${mine.id}`)).costAmount).toBe(500);

      const denied = await http()
        .patch(`/tickets/${mine.id}`)
        .set(as(ed))
        .send({ costAmount: 1, costCurrency: 'USD' })
        .expect(403);
      expect(denied.body.code).toBe('MONEY_NOT_ALLOWED');
    });

    it('never crosses companies', async () => {
      const a = await withFlights();
      const b = await withFlights();
      await http().get(`/flights/${a.out}`).set(as(b.token)).expect(404);
      await post(b.token, '/flights', flightBody(a.airlineId, { flightNumber: 'X1' }), 404);
      await post(
        b.token,
        '/tickets',
        { travelerId: a.travelerId, legs: [{ flightId: b.out }] },
        404,
      );
      await post(
        b.token,
        '/tickets',
        { travelerId: b.travelerId, legs: [{ flightId: a.out }] },
        404,
      );
      await post(
        b.token,
        '/tickets',
        { travelerId: b.travelerId, legs: [{ flightId: b.out, baggage: bags(a.big.id) }] },
        404,
      );

      // The database itself refuses a cross-company reference, even with RLS bypassed.
      const [row] = await owner.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM flights WHERE id = :id',
        { replacements: { id: b.out }, type: QueryTypes.SELECT },
      );
      await expect(
        owner.query(`INSERT INTO tickets (tenant_id, traveler_id) VALUES (:tenant, :traveler)`, {
          replacements: { tenant: row.tenant_id, traveler: a.travelerId },
        }),
      ).rejects.toThrow();
    });
  });
});
