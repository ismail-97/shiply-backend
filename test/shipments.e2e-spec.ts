import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { QueryTypes } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import request from 'supertest';
import { FakeMail, closeAll, resetDatabase, testUrl, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);

describe('shipments and customer portal (e2e)', () => {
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
  const get = async (token: string, path: string, status = 200) =>
    (await http().get(path).set(as(token)).expect(status)).body;

  async function register(url: string | undefined) {
    const res = await http()
      .post('/invitations/register')
      .send({ token: tokenFrom(url), fullName: 'Invited', password: PASSWORD })
      .expect(200);
    return res.body.accessToken as string;
  }

  /** A company with one upcoming ticket leg (capacity 37 kg), a customer and a category. */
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
    const types = (await get(token, '/baggage-types')).items as { id: string; name: string }[];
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
      legs: [
        {
          flightId: flight.id,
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
    const customer = await newCustomer(token);
    return {
      token,
      flight,
      ticket,
      legId: ticket.legs[0].id as string,
      categoryId: category.id as string,
      customer,
    };
  }

  const newCustomer = (token: string) =>
    post(token, '/customers', {
      name: `Mona ${uniq()}`,
      phones: [{ number: '+201000000000' }],
      addresses: [{ countryCode: 'EG', city: 'Cairo', line: '1 Nile St' }],
    });

  type Company = Awaited<ReturnType<typeof company>>;

  const shipmentBody = (c: Company, over: object = {}) => ({
    customerId: c.customer.id,
    ticketLegId: c.legId,
    addressId: c.customer.addresses[0].id,
    phoneId: c.customer.phones[0].id,
    items: [{ categoryId: c.categoryId, description: 'Shirts', quantity: 10, weightKg: 12.5 }],
    ...over,
  });

  async function portalLogin(c: Company, customerId: string) {
    const email = `customer-${uniq()}@test.invalid`;
    await post(c.token, `/customers/${customerId}/portal-invite`, { email });
    return register(mail.last('invite', email)?.url);
  }

  async function editor(ownerToken: string) {
    const email = `editor-${uniq()}@test.invalid`;
    await post(ownerToken, '/team/invitations', { email, role: 'editor' });
    return register(mail.last('invite', email)?.url);
  }

  describe('staff', () => {
    it('numbers shipments, copies the delivery details and records the first status', async () => {
      const c = await company();
      const first = await post(c.token, '/shipments', shipmentBody(c));
      const second = await post(c.token, '/shipments', {
        customerId: (await newCustomer(c.token)).id,
        ticketLegId: c.legId,
      });
      expect(first).toMatchObject({
        number: 1,
        status: 'drafted',
        paymentStatus: 'unpaid',
        weightKg: 12.5,
        delivery: { countryCode: 'EG', line: '1 Nile St', phone: '+201000000000' },
        items: [{ categoryName: 'Clothes', quantity: 10, weightKg: 12.5 }],
      });
      expect(second.number).toBe(2);

      // Editing the customer must not move an existing shipment.
      await patch(c.token, `/customers/${c.customer.id}`, {
        addresses: [{ countryCode: 'EG', line: 'Somewhere else' }],
      });
      const view = await get(c.token, `/shipments/${first.id}`);
      expect(view.delivery.line).toBe('1 Nile St');
      expect(view.history).toMatchObject([{ from: null, to: 'drafted', changedBy: 'Owner' }]);
    });

    it('validates input and refuses details that do not belong to the customer', async () => {
      const c = await company();
      const other = await newCustomer(c.token);
      const { ticketLegId: _, ...noLeg } = shipmentBody(c);
      await post(c.token, '/shipments', noLeg, 400);
      await post(
        c.token,
        '/shipments',
        shipmentBody(c, { items: [{ categoryId: c.categoryId, quantity: 0, weightKg: 1 }] }),
        400,
      );
      const wrong = await post(
        c.token,
        '/shipments',
        shipmentBody(c, { addressId: other.addresses[0].id }),
        404,
      );
      expect(wrong.code).toBe('ADDRESS_NOT_FOUND');
    });

    it('lets an editor move status in any direction, with history, and filters by it', async () => {
      const c = await company();
      const ed = await editor(c.token);
      const shipment = await post(ed, '/shipments', shipmentBody(c));
      await patch(ed, `/shipments/${shipment.id}/status`, { status: 'delivered' });
      await patch(ed, `/shipments/${shipment.id}/status`, { status: 'prepared' });
      await patch(ed, `/shipments/${shipment.id}/status`, { status: 'prepared' });
      await patch(ed, `/shipments/${shipment.id}/status`, { status: 'lost' }, 400);

      const view = await get(ed, `/shipments/${shipment.id}`);
      expect(view.history.map((h: { to: string }) => h.to)).toEqual([
        'drafted',
        'delivered',
        'prepared',
      ]);
      expect((await get(ed, '/shipments?status=prepared')).meta.total).toBe(1);
      expect((await get(ed, '/shipments?status=drafted')).meta.total).toBe(0);
      expect((await get(ed, `/shipments?q=${shipment.number}`)).meta.total).toBe(1);
      expect((await get(ed, `/shipments?q=${c.customer.name.slice(0, 6)}`)).meta.total).toBe(1);
      expect((await get(ed, `/shipments?flightId=${c.flight.id}`)).meta.total).toBe(1);
    });

    it('reports the load on the leg and flight, allowing an overbooking', async () => {
      const c = await company();
      const heavy = [{ categoryId: c.categoryId, quantity: 1, weightKg: 40 }];
      const shipment = await post(c.token, '/shipments', shipmentBody(c, { items: heavy }));
      expect(shipment.leg).toMatchObject({ capacityKg: 37, loadKg: 40 });
      expect((await get(c.token, `/flights/${c.flight.id}`)).loadKg).toBe(40);

      const options = await get(c.token, '/shipments/leg-options?q=Istanbul');
      expect(options.items).toMatchObject([{ id: c.legId, loadKg: 40 }]);

      await post(c.token, `/shipments/${shipment.id}/archive`, {}, 200);
      expect((await get(c.token, `/flights/${c.flight.id}`)).loadKg).toBe(0);
    });

    it('protects a flight, ticket and leg that carry shipments', async () => {
      const c = await company();
      const shipment = await post(c.token, '/shipments', shipmentBody(c));
      const flight = await post(c.token, `/flights/${c.flight.id}/archive`, {}, 409);
      expect(flight.code).toBe('FLIGHT_HAS_SHIPMENTS');
      const ticket = await post(c.token, `/tickets/${c.ticket.id}/archive`, {}, 409);
      expect(ticket.code).toBe('TICKET_HAS_SHIPMENTS');

      // Once the shipment is archived the ticket can be cancelled, and it cannot come back onto it.
      await post(c.token, `/shipments/${shipment.id}/archive`, {}, 200);
      await post(c.token, `/tickets/${c.ticket.id}/archive`, {}, 200);
      const back = await post(c.token, `/shipments/${shipment.id}/unarchive`, {}, 404);
      expect(back.code).toBe('LEG_NOT_FOUND');
      const gone = await post(c.token, '/shipments', shipmentBody(c), 404);
      expect(gone.code).toBe('LEG_NOT_FOUND');
    });
  });

  describe('one shipment per customer per flight', () => {
    it('refuses a second one, however it would come about', async () => {
      const c = await company();
      const first = await post(c.token, '/shipments', shipmentBody(c));
      const again = await post(c.token, '/shipments', shipmentBody(c), 409);
      expect(again.code).toBe('CUSTOMER_ALREADY_ON_FLIGHT');
      // Editing the one that is there stays possible.
      await patch(c.token, `/shipments/${first.id}`, shipmentBody(c, { notes: 'still mine' }));

      // Handing another customer's shipment over is the same thing.
      const other = await newCustomer(c.token);
      const theirs = await post(c.token, '/shipments', {
        customerId: other.id,
        ticketLegId: c.legId,
      });
      await patch(c.token, `/shipments/${theirs.id}`, { customerId: c.customer.id }, 409);

      // Archiving frees the place; restoring is refused once it is taken again.
      await post(c.token, `/shipments/${first.id}/archive`, {}, 200);
      await post(c.token, '/shipments', shipmentBody(c));
      const back = await post(c.token, `/shipments/${first.id}/unarchive`, {}, 409);
      expect(back.code).toBe('CUSTOMER_ALREADY_ON_FLIGHT');
    });

    it('refuses a ticket change that would bring two of them onto one flight', async () => {
      const c = await company();
      await post(c.token, '/shipments', shipmentBody(c));
      const flight = await post(c.token, '/flights', {
        airlineId: c.flight.airline.id,
        flightNumber: 'TK691',
        originCountry: 'TR',
        originCity: 'Istanbul',
        destinationCountry: 'EG',
        destinationCity: 'Cairo',
        departsAt: '2030-03-11T14:30',
        arrivesAt: '2030-03-11T15:45',
      });
      const traveler = await post(c.token, '/travelers', { name: `Omar ${uniq()}` });
      const ticket = await post(c.token, '/tickets', {
        travelerId: traveler.id,
        legs: [{ flightId: flight.id }],
      });
      await post(c.token, '/shipments', shipmentBody(c, { ticketLegId: ticket.legs[0].id }));

      const res = await patch(
        c.token,
        `/tickets/${ticket.id}`,
        { legs: [{ id: ticket.legs[0].id, flightId: c.flight.id }] },
        409,
      );
      expect(res.code).toBe('CUSTOMER_ALREADY_ON_FLIGHT');
    });
  });

  describe('customer portal', () => {
    it('shows a customer only their own shipments, without staff details', async () => {
      const c = await company();
      const neighbour = await newCustomer(c.token);
      const mine = await post(c.token, '/shipments', shipmentBody(c, { notes: 'staff only' }));
      const theirs = await post(c.token, '/shipments', {
        customerId: neighbour.id,
        ticketLegId: c.legId,
      });
      const token = await portalLogin(c, c.customer.id);

      const list = await get(token, '/portal/shipments');
      expect(list.items.map((s: { id: string }) => s.id)).toEqual([mine.id]);
      const view = await get(token, `/portal/shipments/${mine.id}`);
      expect(view).toMatchObject({ status: 'drafted', flight: { flightNumber: 'TK690' } });
      expect(view.history).toHaveLength(1);
      expect(JSON.stringify(view)).not.toMatch(/staff only|Ahmed|capacityKg|changedBy/);
      await get(token, `/portal/shipments/${theirs.id}`, 404);

      for (const path of ['/shipments', `/shipments/${mine.id}`, '/flights', '/customers'])
        await get(token, path, 403);
      await get(c.token, '/portal/shipments', 403);
    });

    it('lists upcoming flights, and past ones only when they carried the customer goods', async () => {
      const c = await company();
      const token = await portalLogin(c, c.customer.id);
      expect((await get(token, '/portal/flights')).meta.total).toBe(1);
      expect((await get(token, '/portal/flights?when=past')).meta.total).toBe(0);

      await post(c.token, '/shipments', shipmentBody(c));
      await owner.query(
        `UPDATE flights SET departs_at_local = '2020-01-01T10:00Z',
                            arrives_at_local = '2020-01-01T12:00Z'
          WHERE id = :id`,
        { replacements: { id: c.flight.id } },
      );
      expect((await get(token, '/portal/flights')).meta.total).toBe(0);
      expect((await get(token, '/portal/flights?when=past')).meta.total).toBe(1);

      const stranger = await newCustomer(c.token);
      const strangerToken = await portalLogin(c, stranger.id);
      expect((await get(strangerToken, '/portal/flights?when=past')).meta.total).toBe(0);
    });
  });

  describe('tenant isolation', () => {
    it('keeps one company away from the shipments of another', async () => {
      const a = await company();
      const b = await company();
      const shipment = await post(a.token, '/shipments', shipmentBody(a));

      await get(b.token, `/shipments/${shipment.id}`, 404);
      await patch(b.token, `/shipments/${shipment.id}/status`, { status: 'delivered' }, 404);
      expect((await get(b.token, '/shipments')).meta.total).toBe(0);
      for (const over of [
        { ticketLegId: a.legId },
        { customerId: a.customer.id },
        { items: [{ categoryId: a.categoryId, quantity: 1, weightKg: 1 }] },
      ])
        await post(b.token, '/shipments', shipmentBody(b, over), 404);

      const appDb = new Sequelize(testUrl('DATABASE_URL'), { dialect: 'postgres', logging: false });
      const [tenant] = await owner.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM customers WHERE id = :id',
        { replacements: { id: b.customer.id }, type: QueryTypes.SELECT },
      );
      await appDb.transaction(async (transaction) => {
        await appDb.query(`SELECT set_config('app.tenant_id', :id, true)`, {
          replacements: { id: tenant.tenant_id },
          transaction,
        });
        for (const table of ['shipments', 'shipment_items', 'shipment_status_history']) {
          const [row] = await appDb.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM ${table}`,
            {
              type: QueryTypes.SELECT,
              transaction,
            },
          );
          expect(row.n).toBe(0);
        }
      });
      await appDb.close();
    });
  });
});
