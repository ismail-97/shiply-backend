import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { QueryTypes } from 'sequelize';
import type { Sequelize } from 'sequelize-typescript';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { FakeMail, closeAll, resetDatabase, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);

class FakeStorage {
  readonly objects = new Map<string, number>();
  lastKey = '';
  async uploadUrl(key: string) {
    this.lastKey = key;
    return `https://storage.test/put/${key}`;
  }
  async saveUrl(key: string) {
    return `https://storage.test/save/${key}`;
  }
  async downloadUrl(key: string) {
    return `https://storage.test/get/${key}`;
  }
  async sizeOf(key: string) {
    return this.objects.get(key) ?? null;
  }
  put(size: number) {
    this.objects.set(this.lastKey, size);
  }
}

describe('shipment assignees (e2e)', () => {
  let app: INestApplication;
  let owner: Sequelize;
  let mail: FakeMail;
  let url: string;
  const storage = new FakeStorage();
  const sockets: Socket[] = [];
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    owner = await resetDatabase();
    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const { MailService } = await import('../src/modules/mail/mail.service.js');
    const { StorageService } = await import('../src/modules/storage/storage.service.js');
    mail = new FakeMail();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailService)
      .useValue(mail)
      .overrideProvider(StorageService)
      .useValue(storage)
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });

  afterAll(async () => {
    sockets.forEach((s) => s.close());
    await closeAll(app, owner);
  });

  const post = async (token: string, path: string, body: object = {}, status = 201) =>
    (await http().post(path).set(as(token)).send(body).expect(status)).body;
  const patch = async (token: string, path: string, body: object, status = 200) =>
    (await http().patch(path).set(as(token)).send(body).expect(status)).body;
  const get = async (token: string, path: string, status = 200) =>
    (await http().get(path).set(as(token)).expect(status)).body;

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
    const id = (await get(token, '/auth/me')).user.id as string;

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
    const legId = ticket.legs[0].id as string;
    const category = await post(token, '/categories', { name: 'Clothes' });
    const customer = await post(token, '/customers', { name: `Mona ${uniq()}` });
    const shipment = await post(token, '/shipments', {
      customerId: customer.id,
      ticketLegId: legId,
      items: [{ categoryId: category.id, quantity: 1, weightKg: 5 }],
    });
    return { token, id, legId, customer, shipment };
  }

  type Company = Awaited<ReturnType<typeof company>>;

  async function join(c: Company, role: 'editor' | 'admin', fullName = 'Editor') {
    const email = `${role}-${uniq()}@test.invalid`;
    await post(c.token, '/team/invitations', { email, role });
    const res = await http()
      .post('/invitations/register')
      .send({ token: tokenFrom(mail.last('invite', email)?.url), fullName, password: PASSWORD })
      .expect(200);
    const token = res.body.accessToken as string;
    const id = (await get(token, '/auth/me')).user.id as string;
    return { token, id, email };
  }

  const memberId = async (c: Company, email: string) =>
    (await get(c.token, `/team/members?q=${email}`)).items[0].id as string;

  const assign = (c: Company, ...assigneeIds: string[]) =>
    patch(c.token, `/shipments/${c.shipment.id}`, { assigneeIds });

  function connect(token: string): Promise<Socket> {
    const socket = io(url, { auth: { token }, transports: ['websocket'], reconnection: false });
    sockets.push(socket);
    return new Promise((resolve, reject) => {
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
    });
  }

  const ids = (page: { items: { id: string }[] }) => page.items.map((i) => i.id);

  it('takes several assignees, keeps them when left out, and clears them when empty', async () => {
    const c = await company();
    const [zoe, adam] = [await join(c, 'editor', 'Zoe'), await join(c, 'admin', 'Adam')];
    expect(c.shipment.assignees).toEqual([]);

    const both = [
      { id: adam.id, name: 'Adam', avatarUrl: null },
      { id: zoe.id, name: 'Zoe', avatarUrl: null },
    ];
    expect((await assign(c, zoe.id, adam.id, zoe.id)).assignees).toEqual(both);
    const path = `/shipments/${c.shipment.id}`;
    expect((await patch(c.token, path, { notes: 'Fragile' })).assignees).toEqual(both);
    expect((await get(c.token, '/shipments')).items[0].assignees).toEqual(both);
    expect((await assign(c)).assignees).toEqual([]);

    const log = await owner.query<{ metadata: object }>(
      `SELECT metadata FROM audit_logs
        WHERE action = 'shipment.assignees_changed' AND target_id = :id ORDER BY id`,
      { replacements: { id: c.shipment.id }, type: QueryTypes.SELECT },
    );
    expect(log).toHaveLength(2);
  });

  it('accepts only active members of the team', async () => {
    const c = await company();
    const other = await company();
    const email = `customer-${uniq()}@test.invalid`;
    await post(c.token, `/customers/${c.customer.id}/portal-invite`, { email });
    const portal = await http()
      .post('/invitations/register')
      .send({
        token: tokenFrom(mail.last('invite', email)?.url),
        fullName: 'Mona',
        password: PASSWORD,
      })
      .expect(200);
    const customerId = (await get(portal.body.accessToken, '/auth/me')).user.id as string;
    const gone = await join(c, 'editor', 'Suspended');
    await assign(c, gone.id);
    await patch(c.token, `/team/members/${await memberId(c, gone.email)}`, {
      status: 'suspended',
    });

    const path = `/shipments/${c.shipment.id}`;
    // Already on it, so saving the form again must not fail.
    expect((await assign(c, gone.id, c.id)).assignees).toHaveLength(2);
    await assign(c);
    for (const id of [other.id, customerId, gone.id, randomUUID()]) {
      const refused = await patch(c.token, path, { assigneeIds: [id] }, 404);
      expect(refused.code).toBe('ASSIGNEE_NOT_FOUND');
    }
    await patch(c.token, path, { assigneeIds: ['nope'] }, 400);

    const editor = await join(c, 'editor', 'Zoe');
    const options = await get(editor.token, '/shipments/assignee-options');
    expect(options.items).toEqual([
      { id: c.id, name: 'Owner' },
      { id: editor.id, name: 'Zoe' },
    ]);
    expect((await get(editor.token, '/shipments/assignee-options?q=zo')).meta.total).toBe(1);
    await get(portal.body.accessToken, '/shipments/assignee-options', 403);
    // The customer sees their shipment without knowing who works on it.
    const own = await get(portal.body.accessToken, `/portal/shipments/${c.shipment.id}`);
    expect(own).not.toHaveProperty('assignees');
  });

  it('puts an editor on what they create, but not an owner', async () => {
    const c = await company();
    const editor = await join(c, 'editor');
    const body = async () => ({
      customerId: (await post(c.token, '/customers', { name: `Omar ${uniq()}` })).id,
      ticketLegId: c.legId,
    });
    const mine = await post(editor.token, '/shipments', await body());
    expect(mine.assignees).toEqual([{ id: editor.id, name: 'Editor', avatarUrl: null }]);
    // Numbering and the leg's load still count the shipments this editor cannot see.
    expect(mine.number).toBe(2);
    expect(mine.leg.loadKg).toBe(5);
    const given = await post(c.token, '/shipments', { ...(await body()), assigneeIds: [c.id] });
    expect(given.assignees).toEqual([{ id: c.id, name: 'Owner', avatarUrl: null }]);
    expect(ids(await get(editor.token, '/shipments'))).toEqual([mine.id]);
  });

  it('hides a shipment and all that belongs to it from an editor who is not on it', async () => {
    const c = await company();
    const editor = await join(c, 'editor');
    const admin = await join(c, 'admin');
    const base = `/shipments/${c.shipment.id}`;
    const files = `/attachments?targetType=shipment&targetId=${c.shipment.id}`;
    const newFile = {
      targetType: 'shipment',
      targetId: c.shipment.id,
      fileName: 'photo.jpg',
      contentType: 'image/jpeg',
      size: 1234,
    };
    const chatFile = { fileName: 'a.jpg', contentType: 'image/jpeg', size: 1234 };
    const unread = `/unread-messages?targetType=shipment&ids=${c.shipment.id}`;

    const { id: fileId } = await post(c.token, '/attachments', newFile);
    storage.put(1234);
    await post(c.token, `/attachments/${fileId}/complete`, {}, 200);
    const { id: chatFileId } = await post(c.token, `${base}/messages/files`, chatFile);
    storage.put(1234);
    await post(c.token, `${base}/messages`, { body: 'Secret', fileIds: [chatFileId] });

    const reads = [
      base,
      `${base}/price`,
      `${base}/messages`,
      files,
      `/attachments/${fileId}/url`,
      `/chat-files/${chatFileId}/url`,
    ];
    const statuses = async (token: string) =>
      Promise.all(reads.map(async (r) => (await http().get(r).set(as(token))).status));

    expect(await statuses(editor.token)).toEqual(reads.map(() => 404));
    await patch(editor.token, base, { notes: 'x' }, 404);
    await patch(editor.token, base, { assigneeIds: [editor.id] }, 404);
    await patch(editor.token, `${base}/status`, { status: 'prepared' }, 404);
    await post(editor.token, `${base}/archive`, {}, 404);
    await post(editor.token, `${base}/unarchive`, {}, 404);
    await post(editor.token, `${base}/messages`, { body: 'x' }, 404);
    await post(editor.token, `${base}/messages/files`, chatFile, 404);
    await post(editor.token, `${base}/messages/read`, {}, 404);
    await post(editor.token, '/attachments', newFile, 404);
    await post(editor.token, `/attachments/${fileId}/complete`, {}, 404);
    await patch(editor.token, `/attachments/${fileId}`, { pieces: 3 }, 404);
    const turned = { contentType: 'image/jpeg', size: 10 };
    await post(editor.token, `/attachments/${fileId}/replacement`, turned, 404);
    await http().delete(`/attachments/${fileId}`).set(as(editor.token)).expect(404);
    expect((await get(editor.token, '/shipments')).meta.total).toBe(0);
    expect(await get(editor.token, unread)).toEqual({});
    // Past the draft, so that it counts as unpaid too.
    await patch(c.token, `${base}/status`, { status: 'prepared' });
    const board = '/dashboard?today=2030-03-10';
    const hidden = await get(editor.token, board);
    expect(hidden.byStatus.prepared).toBe(0);
    expect(hidden.payments.unpaid).toBe(0);
    expect(hidden.soon[0]).toMatchObject({ shipments: 0, loadKg: 5 });

    // Admins need no assignment; an editor needs one.
    expect(await statuses(admin.token)).toEqual(reads.map(() => 200));
    await assign(c, editor.id);
    expect(await statuses(editor.token)).toEqual(reads.map(() => 200));
    expect((await get(editor.token, '/shipments')).meta.total).toBe(1);
    expect(await get(editor.token, unread)).toEqual({ [c.shipment.id]: 1 });
    const shown = await get(editor.token, board);
    expect(shown.byStatus.prepared).toBe(1);
    expect(shown.payments.unpaid).toBe(1);
    expect(shown.soon[0].shipments).toBe(1);

    await assign(c);
    expect(await statuses(editor.token)).toEqual(reads.map(() => 404));
  });

  it('sends chat events only to those who may open the shipment', async () => {
    const c = await company();
    const [on, off] = [await join(c, 'editor', 'On'), await join(c, 'editor', 'Off')];
    await assign(c, on.id);
    const [boss, onSocket, offSocket] = await Promise.all(
      [c.token, on.token, off.token].map(connect),
    );
    const seen = { boss: [] as string[], on: [] as string[], off: [] as string[] };
    boss.onAny((e: string) => seen.boss.push(e));
    onSocket.onAny((e: string) => seen.on.push(e));
    offSocket.onAny((e: string) => seen.off.push(e));
    const ref = { targetType: 'shipment', targetId: c.shipment.id };
    const path = `/shipments/${c.shipment.id}/messages`;
    const count = (list: string[], event: string) => list.filter((e) => e === event).length;

    for (const s of [boss, onSocket, offSocket]) s.emit('chat:join', ref);
    await vi.waitFor(
      () => {
        boss.emit('chat:typing', ref);
        expect(seen.on).toContain('typing');
      },
      { timeout: 5000, interval: 100 },
    );
    await post(c.token, path, { body: 'Secret' });
    await vi.waitFor(() => expect(count(seen.on, 'message:new')).toBe(1));
    await vi.waitFor(() => expect(count(seen.boss, 'message:new')).toBe(1));

    // Taken off: out of the room at once, while an owner stays in without being assigned.
    // `shipment:changed` reaches everyone, and arrives after the room was cleared.
    seen.on.length = 0;
    seen.boss.length = 0;
    await assign(c);
    await vi.waitFor(() => expect(seen.on).toContain('shipment:changed'));
    seen.on.length = 0;
    await post(c.token, path, { body: 'Another' });
    await post(c.token, `${path}/read`, {}, 204);
    boss.emit('chat:typing', ref);
    await vi.waitFor(() => {
      for (const e of ['message:new', 'message:read', 'typing']) expect(seen.boss).toContain(e);
    });
    // A last company-wide event proves the earlier ones would have arrived by now.
    await patch(c.token, `/shipments/${c.shipment.id}/status`, { status: 'prepared' });
    await vi.waitFor(() => expect(seen.on).toContain('shipment:changed'));
    expect(seen.on).toEqual(['shipment:changed']);
    await vi.waitFor(() => expect(count(seen.off, 'shipment:changed')).toBe(2));
    expect(new Set(seen.off)).toEqual(new Set(['shipment:changed']));
  });

  it('changes status and assignees of many at once, with one event and a fixed number of queries', async () => {
    const c = await company();
    const [zoe, adam] = [await join(c, 'editor', 'Zoe'), await join(c, 'editor', 'Adam')];
    const more = async () =>
      (
        await post(c.token, '/shipments', {
          customerId: (await post(c.token, '/customers', { name: `Omar ${uniq()}` })).id,
          ticketLegId: c.legId,
        })
      ).id as string;
    const all = [c.shipment.id as string];
    for (let i = 0; i < 5; i++) all.push(await more());
    const names = async () =>
      (await get(c.token, '/shipments')).items.map((s: { assignees: { name: string }[] }) =>
        s.assignees.map((a) => a.name).join(),
      );
    const bulk = (body: object, status = 200, token = c.token) =>
      patch(token, '/shipments/bulk', body, status);

    await assign(c, zoe.id);
    await patch(c.token, `/shipments/${all[1]}/status`, { status: 'prepared' });
    const socket = await connect(c.token);
    const events: [string, { shipmentIds?: string[] }][] = [];
    socket.onAny((name: string, data) => events.push([name, data]));

    // Queries for two shipments and for the rest: as many.
    const { Sequelize: Db } = await import('sequelize-typescript');
    const ran = vi.spyOn(app.get(Db), 'query');
    const add = { mode: 'add', userIds: [adam.id] };
    expect(await bulk({ ids: all.slice(2, 4), status: 'prepared', assignees: add })).toEqual({
      updated: 2,
    });
    const forTwo = ran.mock.calls.length;
    ran.mockClear();
    expect(await bulk({ ids: [...all, all[0]], status: 'on_way', assignees: add })).toEqual({
      updated: 6,
    });
    expect(ran.mock.calls.length).toBe(forTwo);
    ran.mockRestore();
    expect((await names()).sort()).toEqual(['Adam', 'Adam', 'Adam', 'Adam', 'Adam', 'Adam,Zoe']);
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(events[1][0]).toBe('shipments:changed');
    expect(new Set(events[1][1].shipmentIds)).toEqual(new Set(all));

    // Each keeps its own history, from the status it had.
    const history = (await get(c.token, `/shipments/${all[1]}`)).history;
    expect(history.map((h: { from: string; to: string }) => [h.from, h.to])).toEqual([
      [null, 'drafted'],
      ['drafted', 'prepared'],
      ['prepared', 'on_way'],
    ]);
    const audited = await owner.query<{ action: string; n: number }>(
      `SELECT action, count(*)::int AS n FROM audit_logs
        WHERE target_id IN (:all) AND action <> 'shipment.created' GROUP BY action ORDER BY action`,
      { replacements: { all }, type: QueryTypes.SELECT },
    );
    expect(audited.find((a) => a.action === 'shipment.status_changed')!.n).toBe(9);

    // Nothing left to change: nobody is told.
    expect(await bulk({ ids: all, status: 'on_way' })).toEqual({ updated: 0 });
    const only = { mode: 'replace', userIds: [zoe.id] };
    expect(await bulk({ ids: all, assignees: only })).toEqual({ updated: 6 });
    expect(new Set(await names())).toEqual(new Set(['Zoe']));
    await vi.waitFor(() => expect(events).toHaveLength(3));

    // All or none: one shipment out of reach, or one person who cannot be picked, stops it.
    await assign(c);
    await bulk({ ids: all, status: 'arrived' }, 404, zoe.token);
    await bulk({ ids: all, status: 'arrived' }, 404, adam.token);
    const stranger = { mode: 'add', userIds: [randomUUID()] };
    expect((await bulk({ ids: all, status: 'arrived', assignees: stranger }, 404)).code).toBe(
      'ASSIGNEE_NOT_FOUND',
    );
    const list = (await get(c.token, '/shipments')).items as { status: string }[];
    expect(new Set(list.map((s) => s.status))).toEqual(new Set(['on_way']));
    expect(await bulk({ ids: all.slice(1), status: 'arrived' }, 200, zoe.token)).toEqual({
      updated: 5,
    });
    const other = await company();
    await bulk({ ids: all, status: 'drafted' }, 404, other.token);

    const nobody = { mode: 'replace', userIds: [] };
    expect(await bulk({ ids: all, assignees: nobody })).toEqual({ updated: 5 });
    expect(new Set(await names())).toEqual(new Set(['']));

    await bulk({ ids: all }, 400);
    await bulk({ ids: [], status: 'on_way' }, 400);
    await bulk({ ids: all, assignees: { mode: 'add', userIds: [] } }, 400);
    await bulk({ ids: Array.from({ length: 101 }, () => randomUUID()), status: 'on_way' }, 400);
    await http().patch('/shipments/bulk').send({ ids: all, status: 'on_way' }).expect(401);
  });

  it('puts people out of the chats they lose in a bulk change', async () => {
    const c = await company();
    const editor = await join(c, 'editor');
    await assign(c, editor.id);
    const [boss, socket] = await Promise.all([c.token, editor.token].map(connect));
    const seen: string[] = [];
    socket.onAny((e: string) => seen.push(e));
    const ref = { targetType: 'shipment', targetId: c.shipment.id };
    for (const s of [boss, socket]) s.emit('chat:join', ref);
    await vi.waitFor(
      () => {
        boss.emit('chat:typing', ref);
        expect(seen).toContain('typing');
      },
      { timeout: 5000, interval: 100 },
    );
    const assignees = { mode: 'replace', userIds: [] };
    await patch(c.token, '/shipments/bulk', { ids: [c.shipment.id], assignees });
    await vi.waitFor(() => expect(seen).toContain('shipments:changed'));
    seen.length = 0;
    boss.emit('chat:typing', ref);
    await post(c.token, `/shipments/${c.shipment.id}/messages`, { body: 'Secret' });
    await patch(c.token, `/shipments/${c.shipment.id}/status`, { status: 'prepared' });
    await vi.waitFor(() => expect(seen).toContain('shipment:changed'));
    expect(seen).toEqual(['shipment:changed']);
  });

  it('takes a removed member off their shipments, and keeps companies apart', async () => {
    const c = await company();
    const other = await company();
    const editor = await join(c, 'editor');
    await assign(c, editor.id);
    await get(other.token, `/shipments/${c.shipment.id}`, 404);
    await patch(other.token, `/shipments/${c.shipment.id}`, { assigneeIds: [other.id] }, 404);

    await http()
      .delete(`/team/members/${await memberId(c, editor.email)}`)
      .set(as(c.token))
      .expect(204);
    expect((await get(c.token, `/shipments/${c.shipment.id}`)).assignees).toEqual([]);
  });

  it('gives existing shipments to whoever created them when the table is added', async () => {
    const c = await company();
    const editor = await join(c, 'editor');
    const leaver = await join(c, 'editor');
    const made = async (token: string) => {
      const customer = await post(c.token, '/customers', { name: `Omar ${uniq()}` });
      const body = { customerId: customer.id, ticketLegId: c.legId };
      return (await post(token, '/shipments', body)).id as string;
    };
    const [kept, orphan] = [await made(editor.token), await made(leaver.token)];
    await http()
      .delete(`/team/members/${await memberId(c, leaver.email)}`)
      .set(as(c.token))
      .expect(204);

    const file = '../src/database/migrations/021_shipment_assignees.js';
    const migration = await import(file);
    await migration.down({ sequelize: owner });
    await migration.up({ sequelize: owner });
    const of = async (id: string) => (await get(c.token, `/shipments/${id}`)).assignees;
    expect(await of(kept)).toMatchObject([{ id: editor.id, name: 'Editor' }]);
    expect(await of(orphan)).toEqual([]);
    const forced = await owner.query<{ relname: string }>(
      `SELECT relname FROM pg_class
        WHERE relname IN ('shipments', 'memberships', 'shipment_assignees')
          AND relrowsecurity AND relforcerowsecurity`,
      { type: QueryTypes.SELECT },
    );
    expect(forced).toHaveLength(3);
  });
});
