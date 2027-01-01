import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Sequelize } from 'sequelize-typescript';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { FakeMail, closeAll, resetDatabase, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);

/** Stands in for the bucket: `put` is what a browser does with an upload URL. */
class FakeStorage {
  readonly objects = new Map<string, number>();
  lastKey = '';
  failsToDelete = false;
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
  async delete(key: string) {
    if (this.failsToDelete) throw new Error('storage is down');
    this.objects.delete(key);
  }
  discard(key: string) {
    return this.delete(key);
  }
  async steadyUrl(key: string) {
    return `https://storage.test/steady/${key}`;
  }
  put(size: number) {
    this.objects.set(this.lastKey, size);
  }
}

describe('attachments, chat and realtime (e2e)', () => {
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
  const del = async (token: string, path: string, status = 204) =>
    (await http().delete(path).set(as(token)).expect(status)).body;
  const get = async (token: string, path: string, status = 200) =>
    (await http().get(path).set(as(token)).expect(status)).body;

  async function register(invite: string | undefined) {
    const res = await http()
      .post('/invitations/register')
      .send({ token: tokenFrom(invite), fullName: 'Invited', password: PASSWORD })
      .expect(200);
    return res.body.accessToken as string;
  }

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
    const customer = await post(token, '/customers', { name: `Mona ${uniq()}` });
    const shipment = await post(token, '/shipments', {
      customerId: customer.id,
      ticketLegId: ticket.legs[0].id,
    });
    return { token, traveler, ticket, customer, shipment };
  }

  type Company = Awaited<ReturnType<typeof company>>;

  /** An editor assigned to the company's shipment. */
  async function editorOf(c: Company) {
    const email = `editor-${uniq()}@test.invalid`;
    await post(c.token, '/team/invitations', { email, role: 'editor' });
    const token = await register(mail.last('invite', email)?.url);
    const { user } = await get(token, '/auth/me');
    await patch(c.token, `/shipments/${c.shipment.id}`, { assigneeIds: [user.id] });
    return token;
  }

  async function customerOf(c: Company) {
    const email = `customer-${uniq()}@test.invalid`;
    await post(c.token, `/customers/${c.customer.id}/portal-invite`, { email });
    return register(mail.last('invite', email)?.url);
  }

  const file = (targetType: string, targetId: string, over: object = {}) => ({
    targetType,
    targetId,
    fileName: 'photo.jpg',
    contentType: 'image/jpeg',
    size: 1234,
    ...over,
  });

  async function upload(token: string, targetType: string, targetId: string) {
    const { id } = await post(token, '/attachments', file(targetType, targetId));
    storage.put(1234);
    await post(token, `/attachments/${id}/complete`, {}, 200);
    return id as string;
  }

  function connect(token: string | undefined): Promise<Socket> {
    const socket = io(url, { auth: { token }, transports: ['websocket'], reconnection: false });
    sockets.push(socket);
    return new Promise((resolve, reject) => {
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
    });
  }

  const next = <T>(socket: Socket, event: string) =>
    new Promise<T>((resolve) => socket.once(event, resolve));

  describe('attachments', () => {
    it('lists a file only once storage has it', async () => {
      const c = await company();
      const list = `/attachments?targetType=shipment&targetId=${c.shipment.id}`;
      const { id, uploadUrl } = await post(
        c.token,
        '/attachments',
        file('shipment', c.shipment.id),
      );
      expect(uploadUrl).toContain('/shipment/');

      const early = await post(c.token, `/attachments/${id}/complete`, {}, 409);
      expect(early.code).toBe('UPLOAD_INCOMPLETE');
      expect((await get(c.token, list)).items).toEqual([]);

      storage.put(1234);
      await post(c.token, `/attachments/${id}/complete`, {}, 200);
      const [item] = (await get(c.token, list)).items;
      expect(item).toMatchObject({ id, fileName: 'photo.jpg', shared: false, createdBy: 'Owner' });
      expect(item.previewUrl).toContain('/get/');
      expect((await get(c.token, `/attachments/${id}/url`)).url).toContain('/save/');
      // Asked to show the file, the link opens it in the browser instead of saving it.
      expect((await get(c.token, `/attachments/${id}/url?inline=true`)).url).toContain('/get/');
      await get(c.token, `/attachments/${id}/url?inline=maybe`, 400);
    });

    it('deletes a removed file from storage and from the list', async () => {
      const c = await company();
      const list = `/attachments?targetType=shipment&targetId=${c.shipment.id}`;
      const id = await upload(c.token, 'shipment', c.shipment.id);
      const key = storage.lastKey;
      const other = await company();
      await del(other.token, `/attachments/${id}`, 404);

      // When storage cannot delete, the file stays listed and can be removed again.
      storage.failsToDelete = true;
      await del(c.token, `/attachments/${id}`, 500);
      storage.failsToDelete = false;
      expect((await get(c.token, list)).items).toHaveLength(1);
      expect(storage.objects.has(key)).toBe(true);

      await del(c.token, `/attachments/${id}`);
      expect(storage.objects.has(key)).toBe(false);
      expect((await get(c.token, list)).items).toEqual([]);
      await del(c.token, `/attachments/${id}`, 404);
    });

    it('puts an edited copy in place of a picture and deletes the old one', async () => {
      const c = await company();
      const list = `/attachments?targetType=shipment&targetId=${c.shipment.id}`;
      const id = await upload(c.token, 'shipment', c.shipment.id);
      const old = storage.lastKey;
      await patch(c.token, `/attachments/${id}`, { shared: true, pieces: 3 });

      const base = `/attachments/${id}/replacement`;
      const turned = { contentType: 'image/png', size: 999 };
      const { uploadId } = await post(c.token, base, turned);
      const done = { uploadId, contentType: 'image/png' };
      expect((await post(c.token, `${base}/complete`, done, 409)).code).toBe('UPLOAD_INCOMPLETE');
      expect(storage.objects.has(old)).toBe(true);

      storage.put(999);
      const fresh = storage.lastKey;
      const view = await post(c.token, `${base}/complete`, done, 200);
      expect(view).toMatchObject({ id, size: 999, shared: true, pieces: 3, fileName: 'photo.png' });
      expect(view.previewUrl).toContain(fresh);
      expect(storage.objects.has(old)).toBe(false);
      // Sent twice, it must not delete the picture it just put in place.
      await post(c.token, `${base}/complete`, done, 200);
      expect(storage.objects.has(fresh)).toBe(true);
      expect((await get(c.token, list)).items).toHaveLength(1);

      const other = await company();
      await post(other.token, base, turned, 404);
      await post(other.token, `${base}/complete`, done, 404);
      await post(c.token, base, { ...turned, contentType: 'application/pdf' }, 400);
      const pdf = file('shipment', c.shipment.id, { contentType: 'application/pdf' });
      const { id: pdfId } = await post(c.token, '/attachments', pdf);
      storage.put(1234);
      await post(c.token, `/attachments/${pdfId}/complete`, {}, 200);
      await post(c.token, `/attachments/${pdfId}/replacement`, turned, 404);
    });

    it('rejects other types, oversized files and unknown records', async () => {
      const c = await company();
      const id = c.shipment.id as string;
      const html = file('shipment', id, { contentType: 'text/html' });
      await post(c.token, '/attachments', html, 400);
      await post(c.token, '/attachments', file('shipment', id, { size: 11 * 1024 * 1024 }), 400);
      await post(c.token, '/attachments', file('ticket', randomUUID()), 404);
    });

    it('keeps passport scans from editors and everything from other companies', async () => {
      const c = await company();
      const editor = await editorOf(c);
      const passport = await upload(c.token, 'traveler', c.traveler.id);
      await get(editor, `/attachments/${passport}/url`, 404);
      await get(editor, `/attachments?targetType=traveler&targetId=${c.traveler.id}`, 404);
      await upload(editor, 'ticket', c.ticket.id);

      const other = await company();
      await get(other.token, `/attachments/${passport}/url`, 404);
      await post(other.token, '/attachments', file('shipment', c.shipment.id), 404);
    });

    describe('files of a ticket', () => {
      /** The company's ticket with a flight back, which leaves before nothing else on it. */
      async function roundTrip() {
        const c = await company();
        const [out] = c.ticket.legs;
        const airline = await post(c.token, '/airlines', { name: `Air ${uniq()}` });
        const back = await post(c.token, '/flights', {
          airlineId: airline.id,
          flightNumber: 'TK691',
          originCountry: 'EG',
          originCity: 'Cairo',
          destinationCountry: 'TR',
          destinationCity: 'Istanbul',
          departsAt: '2030-03-20T14:30',
          arrivesAt: '2030-03-20T15:45',
        });
        // Listed first, so only the departure can tell which one is first.
        const legs = [{ flightId: back.id }, { id: out.id, flightId: out.flight.id }];
        const ticket = await patch(c.token, `/tickets/${c.ticket.id}`, { legs });
        const [first, second] = (ticket.legs as { id: string }[]).map((l) => l.id);
        const target = `targetType=ticket&targetId=${c.ticket.id}`;
        const filesOf = async (legId?: string) =>
          (
            await get(
              c.token,
              `/attachments?${target}${legId ? `&ticketLegId=${legId}` : ''}&limit=100`,
            )
          ).items.map((f: { id: string }) => f.id) as string[];
        const add = async (ticketLegId?: string) => {
          const body = file('ticket', c.ticket.id, { ticketLegId });
          const { id } = await post(c.token, '/attachments', body);
          storage.put(1234);
          await post(c.token, `/attachments/${id}/complete`, {}, 200);
          return id as string;
        };
        return { ...c, first, second, out, back, filesOf, add };
      }

      it('are kept per flight, and can move to the other one', async () => {
        const c = await roundTrip();
        const a = await c.add();
        const b = await c.add();
        const d = await c.add(c.second);
        expect((await c.filesOf(c.first)).sort()).toEqual([a, b].sort());
        expect(await c.filesOf(c.second)).toEqual([d]);
        expect(await c.filesOf()).toHaveLength(3);

        const editor = await editorOf(c);
        await post(editor, '/attachments/move', { ids: [a, d], ticketLegId: c.second }, 204);
        expect(await c.filesOf(c.first)).toEqual([b]);
        expect((await c.filesOf(c.second)).sort()).toEqual([a, d].sort());
        expect((await get(c.token, `/attachments/${a}/url`)).url).toBeTruthy();
      });

      it('stay within their ticket', async () => {
        const c = await roundTrip();
        const other = await company();
        const mine = await c.add();
        const onShipment = await upload(c.token, 'shipment', c.shipment.id);
        const strange = other.ticket.legs[0].id as string;
        const move = (token: string, ids: string[], ticketLegId: string) =>
          post(token, '/attachments/move', { ids, ticketLegId }, 404);
        await move(c.token, [mine], strange);
        await move(other.token, [mine], strange);
        // One wrong file, and nothing moves.
        await move(c.token, [mine, onShipment], c.second);
        await move(await customerOf(c), [mine], c.second).catch(() => undefined);
        expect(await c.filesOf(c.first)).toEqual([mine]);

        // Another ticket of the same company.
        const traveler = await post(c.token, '/travelers', { name: 'Omar' });
        const ticket = await post(c.token, '/tickets', {
          travelerId: traveler.id,
          legs: [{ flightId: c.back.id }],
        });
        await move(c.token, [mine], ticket.legs[0].id);
        const wrongLeg = file('ticket', c.ticket.id, { ticketLegId: ticket.legs[0].id });
        await post(c.token, '/attachments', wrongLeg, 404);
        const notTicket = file('shipment', c.shipment.id, { ticketLegId: c.first });
        await post(c.token, '/attachments', notTicket, 400);
      });

      it('go to the remaining flight when theirs is taken off the ticket', async () => {
        const c = await roundTrip();
        const kept = await c.add(c.first);
        const moved = await c.add(c.second);
        // Started and never finished: it must not stand in the way.
        await post(c.token, '/attachments', file('ticket', c.ticket.id, { ticketLegId: c.second }));
        const legs = [{ id: c.first, flightId: c.out.flight.id }];
        await patch(c.token, `/tickets/${c.ticket.id}`, { legs });
        expect((await c.filesOf(c.first)).sort()).toEqual([kept, moved].sort());
      });

      it('are limited to 50 on each flight', async () => {
        const c = await roundTrip();
        const fill = (legId: string, count: number) =>
          owner.query(
            `INSERT INTO attachments (tenant_id, target_type, ticket_id, ticket_leg_id, file_name,
                                      content_type, size, storage_key, uploaded_at, created_by)
             SELECT l.tenant_id, 'ticket', l.ticket_id, l.id, 'x.jpg', 'image/jpeg', 1,
                    gen_random_uuid()::text, now(), m.user_id
               FROM ticket_legs l
               JOIN memberships m ON m.tenant_id = l.tenant_id AND m.role = 'owner'
               CROSS JOIN generate_series(1, :count)
              WHERE l.id = :legId`,
            { replacements: { legId, count } },
          );
        const one = await c.add(c.first);
        await fill(c.second, 50);
        const refused = await post(
          c.token,
          '/attachments/move',
          { ids: [one], ticketLegId: c.second },
          409,
        );
        expect(refused.code).toBe('TOO_MANY_FILES');
        const body = file('ticket', c.ticket.id, { ticketLegId: c.second });
        expect((await post(c.token, '/attachments', body, 409)).code).toBe('TOO_MANY_FILES');
        await c.add(c.first);
        // Taking the flight off would put 52 on the other.
        const legs = [{ id: c.first, flightId: c.out.flight.id }];
        await patch(c.token, `/tickets/${c.ticket.id}`, { legs }, 409);
        expect(await c.filesOf(c.second)).toHaveLength(50);
      });

      it('from before flights had their own go to the first flight', async () => {
        const c = await roundTrip();
        const id = await c.add(c.second);
        const migration = await import(
          // @ts-expect-error A plain JavaScript file without types.
          '../src/database/migrations/025_ticket_leg_files.js'
        );
        await migration.down({ sequelize: owner });
        await migration.up({ sequelize: owner });
        expect(await c.filesOf(c.first)).toEqual([id]);
        expect(await c.filesOf(c.second)).toEqual([]);
      });
    });

    it('counts the pieces a picture shows, and clears the count', async () => {
      const c = await company();
      const editor = await editorOf(c);
      const id = await upload(c.token, 'shipment', c.shipment.id);
      const list = async () =>
        (await get(c.token, `/attachments?targetType=shipment&targetId=${c.shipment.id}`)).items;
      expect((await list())[0].pieces).toBeNull();

      expect((await patch(editor, `/attachments/${id}`, { pieces: 12 })).pieces).toBe(12);
      expect((await list())[0].pieces).toBe(12);
      // Counting leaves the sharing alone.
      expect((await list())[0].shared).toBe(false);

      await patch(c.token, `/attachments/${id}`, { pieces: 0 }, 400);
      await patch(c.token, `/attachments/${id}`, { pieces: 1.5 }, 400);
      await patch(c.token, `/attachments/${id}`, {}, 400);
      expect((await patch(c.token, `/attachments/${id}`, { pieces: null })).pieces).toBeNull();
    });

    it('lists the pictures of filtered shipments, for those the caller may open', async () => {
      const c = await company();
      const legId = c.ticket.legs[0].id as string;
      const mine = await upload(c.token, 'shipment', c.shipment.id);
      const second = await post(c.token, '/customers', { name: 'Sami' });
      const { id: other } = await post(c.token, '/shipments', {
        customerId: second.id,
        ticketLegId: legId,
      });
      const theirs = await upload(c.token, 'shipment', other);
      // Neither a document, nor a file of the ticket itself, nor an unfinished upload.
      const pdf = file('shipment', other, { contentType: 'application/pdf' });
      const { id: pdfId } = await post(c.token, '/attachments', pdf);
      storage.put(1234);
      await post(c.token, `/attachments/${pdfId}/complete`, {}, 200);
      await upload(c.token, 'ticket', c.ticket.id);
      await post(c.token, '/attachments', file('shipment', other));

      const path = `/attachments/shipment-pictures?ticketLegId=${legId}`;
      type Group = { shipmentId: string; pictures: { id: string }[] };
      const ids = async (token: string, at = path) =>
        ((await get(token, at)).items as Group[])
          .flatMap((g) => g.pictures.map((p) => p.id))
          .sort();
      expect(await ids(c.token)).toEqual([mine, theirs].sort());
      const { items, meta } = await get(c.token, `${path}&limit=1`);
      expect(meta).toMatchObject({ total: 2, hasMore: true });
      expect(items).toHaveLength(1);
      const { items: groups } = await get(c.token, path);
      expect(groups.find((g: Group) => g.shipmentId === other)).toMatchObject({
        customerName: 'Sami',
        flightNumber: 'TK690',
        departsAt: '2030-03-10T14:30',
        pictures: [{ id: theirs, previewUrl: expect.stringContaining('/get/') }],
      });

      // The filters and the search of the shipment list.
      const all = '/attachments/shipment-pictures';
      await patch(c.token, `/shipments/${other}/status`, { status: 'prepared' });
      expect(await ids(c.token, `${all}?status=prepared`)).toEqual([theirs]);
      expect(await ids(c.token, `${all}?q=sami`)).toEqual([theirs]);
      expect(await ids(c.token, `${all}?departsFrom=2030-03-11`)).toEqual([]);
      await get(c.token, `${all}?status=nope`, 400);

      // An editor gets only the shipments they are on, and another company nothing.
      const editor = await editorOf(c);
      expect(await ids(editor)).toEqual([mine]);
      expect(await ids(editor, all)).toEqual([mine]);
      const stranger = (await company()).token;
      expect(await ids(stranger)).toEqual([]);
      expect(await ids(stranger, all)).toEqual([]);
      await get(await customerOf(c), path, 403);
      await post(c.token, `/shipments/${other}/archive`, {}, 200);
      expect(await ids(c.token)).toEqual([mine]);
    });

    it('gives a person a picture of their own, seen on the shipments they work on', async () => {
      const c = await company();
      const editor = await editorOf(c);
      const face = { contentType: 'image/jpeg', size: 500 };
      const seen = async () =>
        (await get(c.token, `/shipments/${c.shipment.id}`)).assignees[0].avatarUrl;
      expect(await get(editor, '/profile')).toEqual({ avatarUrl: null });
      expect(await seen()).toBeNull();

      const { uploadId } = await post(editor, '/profile/avatar', face);
      expect((await post(editor, '/profile/avatar/complete', { uploadId }, 409)).code).toBe(
        'UPLOAD_INCOMPLETE',
      );
      storage.put(500);
      const first = storage.lastKey;
      // Another person cannot take the upload as theirs.
      await post(c.token, '/profile/avatar/complete', { uploadId }, 409);
      const { avatarUrl } = await post(editor, '/profile/avatar/complete', { uploadId }, 200);
      expect(avatarUrl).toContain(first);
      expect(await get(editor, '/profile')).toEqual({ avatarUrl });
      expect(await seen()).toBe(avatarUrl);
      expect(await get(c.token, '/profile')).toEqual({ avatarUrl: null });
      await post(editor, '/profile/avatar/complete', { uploadId }, 200);
      expect(storage.objects.has(first)).toBe(true);

      const again = await post(editor, '/profile/avatar', face);
      storage.put(500);
      const second = storage.lastKey;
      await post(editor, '/profile/avatar/complete', { uploadId: again.uploadId }, 200);
      expect(storage.objects.has(first)).toBe(false);

      await del(editor, '/profile/avatar');
      expect(storage.objects.has(second)).toBe(false);
      expect(await seen()).toBeNull();
      await del(editor, '/profile/avatar');

      await post(editor, '/profile/avatar', { ...face, contentType: 'image/svg+xml' }, 400);
      await post(editor, '/profile/avatar', { ...face, size: 2 * 1024 * 1024 }, 400);
      await http().get('/profile').expect(401);
    });

    it('shows a customer only the files shared with them', async () => {
      const c = await company();
      const hidden = await upload(c.token, 'shipment', c.shipment.id);
      const shown = await upload(c.token, 'shipment', c.shipment.id);
      await patch(c.token, `/attachments/${shown}`, { shared: true });
      const passport = await upload(c.token, 'traveler', c.traveler.id);
      const refused = await patch(c.token, `/attachments/${passport}`, { shared: true }, 409);
      expect(refused.code).toBe('FILE_NOT_SHAREABLE');

      const portal = await customerOf(c);
      const base = `/portal/shipments/${c.shipment.id}/files`;
      const { items } = await get(portal, base);
      expect(items.map((i: { id: string }) => i.id)).toEqual([shown]);
      await get(portal, `${base}/${shown}/url`);
      await get(portal, `${base}/${hidden}/url`, 404);
      await get(portal, `/attachments/${shown}/url`, 403);

      const other = await company();
      await get(await customerOf(other), base, 404);
    });
  });

  describe('chat', () => {
    it('counts unread messages per person and records reads', async () => {
      const c = await company();
      const editor = await editorOf(c);
      const path = `/shipments/${c.shipment.id}/messages`;
      const unread = `/unread-messages?targetType=shipment&ids=${c.shipment.id}`;

      await post(c.token, path, { body: 'Weighed it' });
      await post(c.token, path, { body: 'Ready' });
      expect(await get(editor, unread)).toEqual({ [c.shipment.id]: 2 });
      expect(await get(c.token, unread)).toEqual({});

      await post(editor, `${path}/read`, {}, 204);
      expect(await get(editor, unread)).toEqual({});

      const page = await get(editor, path);
      expect(page.items.map((m: { body: string }) => m.body)).toEqual(['Ready', 'Weighed it']);
      expect(page.reads).toHaveLength(2);
    });

    it('lets a message answer an earlier one of the same chat', async () => {
      const c = await company();
      const editor = await editorOf(c);
      const path = `/shipments/${c.shipment.id}/messages`;

      const first = await post(c.token, path, { body: 'Weighed it: 12 kg' });
      const reply = await post(editor, path, { body: 'Thanks', replyToId: first.id });
      expect(reply.replyTo).toEqual({
        id: first.id,
        author: 'Owner',
        body: 'Weighed it: 12 kg',
        files: 0,
        thumbnail: null,
      });
      expect(first.replyTo).toBeNull();
      const page = await get(c.token, path);
      expect(page.items[0].replyTo).toMatchObject({ id: first.id, author: 'Owner' });

      // Only a message of this chat can be answered: not another chat, company or a made-up one.
      const ticketPath = `/tickets/${c.ticket.id}/messages`;
      const elsewhere = await post(c.token, ticketPath, { body: 'Seat' });
      const code = async (token: string, body: object, route = path) =>
        (await post(token, route, body, 404)).code;
      expect(await code(c.token, { body: 'x', replyToId: elsewhere.id })).toBe(
        'REPLY_TARGET_NOT_FOUND',
      );
      expect(await code(c.token, { body: 'x', replyToId: randomUUID() })).toBe(
        'REPLY_TARGET_NOT_FOUND',
      );
      const other = await company();
      expect(
        await code(
          other.token,
          { body: 'x', replyToId: first.id },
          `/shipments/${other.shipment.id}/messages`,
        ),
      ).toBe('REPLY_TARGET_NOT_FOUND');
      await post(c.token, path, { body: 'x', replyToId: 'nope' }, 400);
    });

    it('carries files, with or without text, once storage has them', async () => {
      const c = await company();
      const editor = await editorOf(c);
      const path = `/shipments/${c.shipment.id}/messages`;
      const video = { fileName: 'box.mp4', contentType: 'video/mp4', size: 1234 };

      const html = { ...video, contentType: 'text/html' };
      await post(c.token, `${path}/files`, html, 400);
      await post(c.token, `${path}/files`, { ...video, size: 6 * 1024 * 1024 }, 400);
      await post(c.token, path, {}, 400);

      const { id } = await post(c.token, `${path}/files`, video);
      storage.put(1);
      const early = await post(c.token, path, { fileIds: [id] }, 409);
      expect(early.code).toBe('UPLOAD_INCOMPLETE');
      await get(c.token, `/chat-files/${id}/url`, 404);

      storage.put(1234);
      // Someone else's upload, and another chat's, cannot be sent.
      await post(editor, path, { fileIds: [id] }, 404);
      await post(c.token, `/tickets/${c.ticket.id}/messages`, { fileIds: [id] }, 404);
      const sent = await post(c.token, path, { fileIds: [id] });
      expect(sent).toMatchObject({ body: '', files: [{ id, fileName: 'box.mp4' }] });
      await post(c.token, path, { fileIds: [id] }, 404);

      const [message] = (await get(editor, path)).items;
      expect(message.files[0].previewUrl).toContain('/get/');
      expect((await get(editor, `/chat-files/${id}/url`)).url).toContain('/save/');
      expect((await get(editor, `/chat-files/${id}/url?inline=true`)).url).toContain('/get/');
      await get((await company()).token, `/chat-files/${id}/url`, 404);
      await get(await customerOf(c), `/chat-files/${id}/url`, 403);
      // Chat files are not the record's files, so the customer can never be given them.
      const files = `/attachments?targetType=shipment&targetId=${c.shipment.id}`;
      expect((await get(c.token, files)).items).toEqual([]);
    });

    it('imports files into the chat, and records who sent a file', async () => {
      const c = await company();
      const editor = await editorOf(c);
      const path = `/shipments/${c.shipment.id}/messages`;
      const sent = { sentBy: 'ali', sentAt: '2026-12-09T00:37:00.000Z' };

      // Who sent a file is set by whoever imports, so an editor cannot.
      const mine = file('shipment', c.shipment.id, sent);
      expect((await post(editor, '/attachments', mine, 403)).code).toBe('IMPORT_NOT_ALLOWED');
      const { id: attached } = await post(c.token, '/attachments', mine);
      storage.put(1234);
      await post(c.token, `/attachments/${attached}/complete`, {}, 200);
      const [listed] = (
        await get(c.token, `/attachments?targetType=shipment&targetId=${c.shipment.id}`)
      ).items;
      expect(listed).toMatchObject({ sentBy: 'ali', sentAt: sent.sentAt });
      expect(
        (await get(c.token, `/attachments?targetType=shipment&targetId=${c.shipment.id}`)).items,
      ).toHaveLength(1);

      // A picture sent in the chat: a message of its own, by its sender, at its time.
      const { id: photo } = await post(c.token, `${path}/files`, {
        fileName: 'IMG-1.jpg',
        contentType: 'image/jpeg',
        size: 1234,
      });
      const at = '2026-12-09T00:37:00.000Z';
      const messages = [
        { author: 'ali', body: 'weighed', sentAt: at },
        { author: 'ali', body: '', fileIds: [photo], sentAt: at, replyTo: 0 },
      ];
      await post(c.token, `${path}/import`, { messages: [{ author: 'ali', sentAt: at }] }, 400);
      await post(
        c.token,
        `${path}/import`,
        { messages: [messages[0], { ...messages[1], fileIds: [photo, photo] }] },
        400,
      );
      storage.put(1);
      expect((await post(c.token, `${path}/import`, { messages }, 409)).code).toBe(
        'UPLOAD_INCOMPLETE',
      );
      storage.put(1234);
      await post(c.token, `${path}/import`, { messages });

      const page = await get(c.token, `${path}?sort=created&order=asc`);
      expect(page.items[1]).toMatchObject({
        body: '',
        imported: true,
        author: { name: 'ali' },
        files: [{ id: photo, fileName: 'IMG-1.jpg' }],
        replyTo: { body: 'weighed' },
      });

      // Answering the picture quotes it with a thumbnail, not just its words.
      const answer = await post(c.token, path, { body: 'Nice', replyToId: page.items[1].id });
      expect(answer.replyTo).toMatchObject({ body: '', files: 1 });
      expect(answer.replyTo.thumbnail).toContain('/get/');
    });

    it('gives each ticket its own chat', async () => {
      const c = await company();
      const editor = await editorOf(c);
      const path = `/tickets/${c.ticket.id}/messages`;
      const unread = (targetType: string, id: string) =>
        get(editor, `/unread-messages?targetType=${targetType}&ids=${id}`);
      const socket = await connect(editor);

      const received = next<object>(socket, 'message:new');
      await post(c.token, path, { body: 'Seat booked' });
      expect(await received).toMatchObject({ targetType: 'ticket', targetId: c.ticket.id });
      expect(await unread('ticket', c.ticket.id)).toEqual({ [c.ticket.id]: 1 });
      expect(await unread('shipment', c.shipment.id)).toEqual({});
      expect((await get(editor, `/shipments/${c.shipment.id}/messages`)).items).toEqual([]);

      await post(editor, `${path}/read`, {}, 204);
      await post(editor, `${path}/read`, {}, 204);
      expect(await unread('ticket', c.ticket.id)).toEqual({});
      expect((await get(editor, path)).items).toHaveLength(1);

      await get(await customerOf(c), path, 403);
      const other = await company();
      await get(other.token, path, 404);
      await post(other.token, path, { body: 'hi' }, 404);
    });

    describe('notes', () => {
      type Note = { id: string; body: string; author: { name: string } };
      const bodies = async (token: string, path: string) =>
        ((await get(token, path)).items as Note[]).map((m) => m.body);

      it('keep who wrote them, on shipments and tickets', async () => {
        const c = await company();
        const editor = await editorOf(c);
        for (const base of [`/shipments/${c.shipment.id}`, `/tickets/${c.ticket.id}`]) {
          const mine = await post(c.token, `${base}/notes`, { body: ' Call first ' });
          expect(mine).toMatchObject({
            body: 'Call first',
            author: { name: 'Owner' },
            movedBy: null,
            removable: true,
          });
          const theirs = await post(editor, `${base}/notes`, { body: 'Fragile' });
          expect((await get(editor, `${base}/notes`)).items).toMatchObject([
            { body: 'Fragile', author: { name: 'Invited' }, removable: true },
            { body: 'Call first', author: { name: 'Owner' }, removable: false },
          ]);
          // They are not part of the conversation, and it has nothing to take back.
          expect(await bodies(c.token, `${base}/messages`)).toEqual([]);
          const back = await post(c.token, `${base}/notes/${mine.id}/to-chat`, {}, 409);
          expect(back.code).toBe('NOTE_NOT_FROM_CHAT');
          await post(c.token, `${base}/notes`, { body: '  ' }, 400);

          const refused = await post(editor, `${base}/notes/${mine.id}/archive`, {}, 403);
          expect(refused.code).toBe('NOTE_NOT_YOURS');
          await post(c.token, `${base}/notes/${theirs.id}/archive`, {}, 204);
          await post(c.token, `${base}/notes/${theirs.id}/archive`, {}, 404);
          expect(await bodies(c.token, `${base}/notes`)).toEqual(['Call first']);
        }
      });

      it('take a message out of the chat and give it back, as it was written', async () => {
        const c = await company();
        const editor = await editorOf(c);
        const base = `/shipments/${c.shipment.id}`;
        const unread = `/unread-messages?targetType=shipment&ids=${c.shipment.id}`;
        const { id: fileId } = await post(editor, `${base}/messages/files`, {
          fileName: 'door.png',
          contentType: 'image/png',
          size: 10,
        });
        storage.put(10);
        const sent = await post(editor, `${base}/messages`, { body: 'Code 42', fileIds: [fileId] });
        const answer = { body: 'Thanks', replyToId: sent.id };
        await post(editor, `${base}/messages`, answer);
        expect(await get(c.token, unread)).toEqual({ [c.shipment.id]: 2 });

        const socket = await connect(c.token);
        const event = next(socket, 'note:changed');
        const move = { messageId: sent.id };
        const note = await post(c.token, `${base}/notes/from-chat`, move);
        expect(note).toMatchObject({
          id: sent.id,
          body: 'Code 42',
          author: sent.author,
          createdAt: sent.createdAt,
          files: [{ id: fileId, fileName: 'door.png' }],
          movedBy: 'Owner',
        });
        expect(await event).toEqual({
          targetType: 'shipment',
          targetId: c.shipment.id,
          messageId: sent.id,
          isNote: true,
        });
        expect((await get(c.token, `${base}/notes`)).items).toMatchObject([note]);
        expect(await get(c.token, unread)).toEqual({ [c.shipment.id]: 1 });
        // What answered it still shows what it answered; new answers are refused.
        expect((await get(c.token, `${base}/messages`)).items).toMatchObject([
          { body: 'Thanks', replyTo: { id: sent.id, body: 'Code 42' } },
        ]);
        await post(c.token, `${base}/messages`, answer, 404);
        await post(c.token, `${base}/notes/from-chat`, move, 404);

        await post(editor, `${base}/notes/${sent.id}/to-chat`, {}, 204);
        expect(await bodies(c.token, `${base}/messages`)).toEqual(['Thanks', 'Code 42']);
        expect(await bodies(c.token, `${base}/notes`)).toEqual([]);
      });

      it('are closed to customers, other companies and other records', async () => {
        const c = await company();
        const base = `/shipments/${c.shipment.id}`;
        const sent = await post(c.token, `${base}/messages`, { body: 'Secret' });
        const customer = await customerOf(c);
        await get(customer, `${base}/notes`, 403);
        await post(customer, `${base}/notes`, { body: 'x' }, 403);
        const other = await company();
        await get(other.token, `${base}/notes`, 404);
        const move = { messageId: sent.id };
        await post(other.token, `${base}/notes/from-chat`, move, 404);
        await post(c.token, `/tickets/${c.ticket.id}/notes/from-chat`, move, 404);
        await post(other.token, `/shipments/${other.shipment.id}/notes/from-chat`, move, 404);
      });

      it('typed in the forms have an author, who changes only with the text', async () => {
        const c = await company();
        const editor = await editorOf(c);
        for (const path of [`/shipments/${c.shipment.id}`, `/tickets/${c.ticket.id}`]) {
          expect(await get(c.token, path)).toMatchObject({ notes: null, notesBy: null });
          await patch(editor, path, { notes: 'Ring twice' });
          const same = await patch(c.token, path, { notes: 'Ring twice' });
          expect(same).toMatchObject({ notes: 'Ring twice', notesBy: 'Invited' });
          expect((await patch(c.token, path, { notes: 'Ring once' })).notesBy).toBe('Owner');
          expect((await patch(c.token, path, { notes: null })).notesBy).toBeNull();
        }
      });
    });

    it('is closed to customers and other companies', async () => {
      const c = await company();
      const path = `/shipments/${c.shipment.id}/messages`;
      await get(await customerOf(c), path, 403);
      const other = await company();
      await get(other.token, path, 404);
      await post(other.token, path, { body: 'hi' }, 404);
    });
  });

  describe('realtime', () => {
    it('refuses sockets without a staff token', async () => {
      const c = await company();
      await expect(connect(undefined)).rejects.toThrow('UNAUTHORIZED');
      await expect(connect('nonsense')).rejects.toThrow('UNAUTHORIZED');
      await expect(connect(await customerOf(c))).rejects.toThrow('UNAUTHORIZED');
    });

    it('delivers messages, changes and typing within one company only', async () => {
      const c = await company();
      const other = await company();
      const editor = await editorOf(c);
      const [mine, theirs] = await Promise.all([connect(editor), connect(other.token)]);
      const leaked: unknown[] = [];
      theirs.onAny((...args) => leaked.push(args));

      const message = next<{ body: string }>(mine, 'message:new');
      await post(c.token, `/shipments/${c.shipment.id}/messages`, { body: 'Hello' });
      expect((await message).body).toBe('Hello');

      const changed = next(mine, 'shipment:changed');
      await patch(c.token, `/shipments/${c.shipment.id}/status`, { status: 'prepared' });
      expect(await changed).toEqual({ shipmentId: c.shipment.id });

      const writer = await connect(c.token);
      const ref = { targetType: 'shipment', targetId: c.shipment.id };
      mine.emit('chat:join', ref);
      theirs.emit('chat:join', ref);
      writer.emit('chat:join', ref);
      const typing = next<{ name: string }>(mine, 'typing');
      // Joins are not acknowledged, so the first signal may go out before both are in the room.
      const resend = setInterval(() => writer.emit('chat:typing', ref), 100);
      expect((await typing).name).toBe('Owner');
      clearInterval(resend);
      expect(leaked).toEqual([]);
    });

    it('drops the socket when its session is logged out', async () => {
      const c = await company();
      const email = `editor-${uniq()}@test.invalid`;
      await post(c.token, '/team/invitations', { email, role: 'editor' });
      const registered = await http()
        .post('/invitations/register')
        .send({
          token: tokenFrom(mail.last('invite', email)?.url),
          fullName: 'Editor',
          password: PASSWORD,
        })
        .expect(200);
      const socket = await connect(registered.body.accessToken);

      const dropped = next<string>(socket, 'disconnect');
      await http().post('/auth/logout').set('Cookie', registered.headers['set-cookie']).expect(204);
      expect(await dropped).toBe('io server disconnect');
    });
  });
});
