import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Sequelize } from 'sequelize-typescript';
import request from 'supertest';
import { FakeMail, closeAll, resetDatabase, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);

describe('shipment filters (e2e)', () => {
  let app: INestApplication;
  let owner: Sequelize;
  let mail: FakeMail;
  let c: Awaited<ReturnType<typeof company>>;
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
    c = await company();
  });

  afterAll(() => closeAll(app, owner));

  const post = async (token: string, path: string, body: object = {}, status = 201) =>
    (await http().post(path).set(as(token)).send(body).expect(status)).body;
  const get = async (token: string, path: string, status = 200) =>
    (await http().get(path).set(as(token)).expect(status)).body;

  async function signup() {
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
    return { token, id: (await get(token, '/auth/me')).user.id as string };
  }

  async function editorOf(token: string, fullName: string) {
    const email = `editor-${uniq()}@test.invalid`;
    await post(token, '/team/invitations', { email, role: 'editor' });
    const res = await http()
      .post('/invitations/register')
      .send({ token: tokenFrom(mail.last('invite', email)?.url), fullName, password: PASSWORD })
      .expect(200);
    const own = res.body.accessToken as string;
    return { token: own, id: (await get(own, '/auth/me')).user.id as string };
  }

  /** Ahmed flies out on the 10th and back on the 20th; Sara only out. Four shipments, A to D. */
  async function company() {
    const boss = await signup();
    const { token } = boss;
    const [zoe, adam] = [await editorOf(token, 'Zoe'), await editorOf(token, 'Adam')];
    const airline = await post(token, '/airlines', { name: 'Turkish' });
    const flight = (flightNumber: string, departsAt: string, arrivesAt: string) =>
      post(token, '/flights', {
        airlineId: airline.id,
        flightNumber,
        originCountry: 'TR',
        originCity: 'Istanbul',
        destinationCountry: 'EG',
        destinationCity: 'Cairo',
        departsAt,
        arrivesAt,
      });
    // The last and first minutes of a day, where a time zone slip would show.
    const out = await flight('TK690', '2030-03-10T23:59', '2030-03-11T01:15');
    const back = await flight('TK691', '2030-03-20T00:00', '2030-03-20T02:00');
    const ahmed = await post(token, '/travelers', { name: 'Ahmed' });
    const sara = await post(token, '/travelers', { name: 'Sara' });
    const round = await post(token, '/tickets', {
      travelerId: ahmed.id,
      legs: [{ flightId: out.id }, { flightId: back.id }],
    });
    const single = await post(token, '/tickets', {
      travelerId: sara.id,
      legs: [{ flightId: out.id }],
    });
    const legOf = (ticket: { legs: { id: string; flight: { id: string } }[] }, id: string) =>
      ticket.legs.find((l) => l.flight.id === id)!.id;

    const make = async (ticketLegId: string, status: string, assigneeIds: string[]) => {
      const customer = await post(token, '/customers', { name: `Mona ${uniq()}` });
      const made = await post(token, '/shipments', {
        customerId: customer.id,
        ticketLegId,
        assigneeIds,
      });
      if (status !== 'drafted')
        await http()
          .patch(`/shipments/${made.id}/status`)
          .set(as(token))
          .send({ status })
          .expect(200);
      return made.id as string;
    };
    const names = new Map([
      [await make(legOf(round, out.id), 'drafted', [zoe.id]), 'A'],
      [await make(legOf(round, back.id), 'prepared', [zoe.id, adam.id]), 'B'],
      [await make(legOf(single, out.id), 'arrived', [adam.id]), 'C'],
      [await make(legOf(single, out.id), 'drafted', []), 'D'],
    ]);
    const idOf = (name: string) => [...names].find(([, n]) => n === name)![0];
    await owner.query(
      `UPDATE shipments SET payment_status = CASE id WHEN :a THEN 'paid' ELSE 'partial' END
        WHERE id IN (:a, :b)`,
      { replacements: { a: idOf('A'), b: idOf('B') } },
    );
    return { token, zoe, adam, out, back, ahmed, sara, names };
  }

  /** The names of the shipments found, in order, and a total that agrees with them. */
  async function found(params: Record<string, string>, token = c.token) {
    const page = await get(token, `/shipments?${new URLSearchParams(params)}`);
    const list = page.items.map((i: { id: string }) => c.names.get(i.id)).sort();
    expect(page.meta.total).toBe(list.length);
    return list.join('');
  }

  it('filters by each field, with several values meaning any of them', async () => {
    expect(await found({})).toBe('ABCD');
    expect(await found({ status: 'drafted' })).toBe('AD');
    expect(await found({ status: 'prepared,arrived' })).toBe('BC');
    expect(await found({ paymentStatus: 'unpaid' })).toBe('CD');
    expect(await found({ paymentStatus: 'paid,partial' })).toBe('AB');
    expect(await found({ flightId: c.out.id })).toBe('ACD');
    expect(await found({ flightId: `${c.out.id},${c.back.id}` })).toBe('ABCD');
    expect(await found({ travelerId: c.ahmed.id })).toBe('AB');
    expect(await found({ travelerId: `${c.ahmed.id},${c.sara.id}` })).toBe('ABCD');
    expect(await found({ assigneeId: c.zoe.id })).toBe('AB');
    expect(await found({ assigneeId: `${c.zoe.id},${c.adam.id}` })).toBe('ABC');
    expect(await found({ unassigned: 'true' })).toBe('D');
    expect(await found({ assigneeId: c.adam.id, unassigned: 'true' })).toBe('BCD');
    expect(await found({ flightId: randomUUID() })).toBe('');
  });

  it('includes both ends of the departure dates', async () => {
    expect(await found({ departsFrom: '2030-03-10', departsTo: '2030-03-10' })).toBe('ACD');
    expect(await found({ departsFrom: '2030-03-11' })).toBe('B');
    expect(await found({ departsFrom: '2030-03-20', departsTo: '2030-03-20' })).toBe('B');
    expect(await found({ departsTo: '2030-03-19' })).toBe('ACD');
    expect(await found({ departsFrom: '2030-03-11', departsTo: '2030-03-19' })).toBe('');
  });

  it('applies every filter, on the same leg of a round trip', async () => {
    expect(await found({ travelerId: c.ahmed.id, flightId: c.back.id })).toBe('B');
    expect(await found({ travelerId: c.sara.id, flightId: c.back.id })).toBe('');
    // Ahmed's ticket has both flights, but no leg of it is the first flight on the 20th.
    expect(await found({ flightId: c.out.id, departsFrom: '2030-03-20' })).toBe('');
    expect(
      await found({
        flightId: c.out.id,
        travelerId: `${c.ahmed.id},${c.sara.id}`,
        status: 'drafted',
        paymentStatus: 'unpaid,paid',
        assigneeId: c.zoe.id,
        departsTo: '2030-03-10',
      }),
    ).toBe('A');
  });

  it('never shows an editor more than their own shipments', async () => {
    expect(await found({}, c.zoe.token)).toBe('AB');
    expect(await found({ assigneeId: c.adam.id }, c.zoe.token)).toBe('B');
    expect(await found({ unassigned: 'true' }, c.zoe.token)).toBe('');
    expect(await found({ assigneeId: c.zoe.id, unassigned: 'true' }, c.adam.token)).toBe('B');
    expect(await found({ flightId: c.out.id }, c.zoe.token)).toBe('A');
  });

  it('refuses values it does not know', async () => {
    const many = Array.from({ length: 51 }, () => randomUUID()).join(',');
    for (const bad of [
      'status=lost',
      'status=drafted,lost',
      'status=',
      'paymentStatus=free',
      'flightId=nope',
      `travelerId=${c.sara.id},x');--`,
      `assigneeId=${many}`,
      'departsFrom=2030-02-31',
      'departsFrom=0000-01-01',
      'departsTo=9999-12-31',
      'departsFrom=2030-03-11&departsTo=2030-03-10',
    ])
      expect((await http().get(`/shipments?${bad}`).set(as(c.token))).status, bad).toBe(400);
  });

  it('names what a link filters by, within the company', async () => {
    const path = `/shipments/filter-labels?flightId=${c.out.id},${randomUUID()}&travelerId=${c.sara.id}&assigneeId=${c.zoe.id}`;
    const labels = await get(c.adam.token, path);
    expect(labels.flights).toHaveLength(1);
    expect(labels.flights[0]).toMatchObject({ id: c.out.id, flightNumber: 'TK690' });
    expect(labels.travelers).toEqual([{ id: c.sara.id, name: 'Sara' }]);
    expect(labels.assignees).toEqual([{ id: c.zoe.id, name: 'Zoe' }]);

    const nothing = { flights: [], travelers: [], assignees: [] };
    expect(await get(c.token, '/shipments/filter-labels')).toEqual(nothing);
    const other = await signup();
    expect(await get(other.token, path)).toEqual(nothing);
    expect((await get(other.token, `/shipments?flightId=${c.out.id}`)).meta.total).toBe(0);
    await http().get(path).expect(401);
  });
});
