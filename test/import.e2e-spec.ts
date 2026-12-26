import { randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Sequelize } from 'sequelize-typescript';
import request from 'supertest';
import { FakeMail, closeAll, resetDatabase, tokenFrom, useTestEnv } from './helpers.js';

useTestEnv();

const PASSWORD = 'correct horse battery';
const uniq = () => randomUUID().slice(0, 8);

/** A zip with stored (uncompressed) entries. */
function zipOf(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const path = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(path.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    local.copy(entry, 16, 14, 26);
    entry.writeUInt16LE(path.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, path, data);
    central.push(entry, path);
    offset += 30 + path.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const EXPORT = zipOf({
  'WhatsApp Chat.txt': [
    '12/13/26, 12:00 - ali: photo.jpg (file attached)',
    '12/13/26, 12:00 - ali: weighed',
    '12/14/26, 11:43 - Sami: المصاريف:\n100 جنيه تيكيت',
  ].join('\n'),
  'photo.jpg': 'not really a photo',
  'run.exe': 'nope',
  'Mama.vcf': 'BEGIN:VCARD\nFN:Mama\nTEL:+90 531 000 00 00\nEND:VCARD',
});

describe('WhatsApp import (e2e)', () => {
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

  afterAll(async () => {
    await closeAll(app, owner);
  });

  const post = async (token: string, path: string, body: object, status = 201) =>
    (await http().post(path).set(as(token)).send(body).expect(status)).body;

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
    return login.body.accessToken as string;
  }

  async function editorOf(token: string) {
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

  async function ticket(token: string) {
    const airline = await post(token, '/airlines', { name: 'Egypt Air' });
    const traveler = await post(token, '/travelers', { name: `Mona ${uniq()}` });
    const flight = await post(token, '/flights', {
      airlineId: airline.id,
      flightNumber: 'MS738',
      originCountry: 'TR',
      originCity: 'Istanbul',
      destinationCountry: 'EG',
      destinationCity: 'Cairo',
      departsAt: '2030-03-10T14:30',
      arrivesAt: '2030-03-10T15:45',
    });
    const created = await post(token, '/tickets', {
      travelerId: traveler.id,
      legs: [{ flightId: flight.id }],
    });
    return created.id as string;
  }

  const upload = (token: string, zip: Buffer) =>
    http()
      .post('/imports/whatsapp')
      .set(as(token))
      .attach('file', zip, 'WhatsApp Chat with رحلة.zip');

  it('reads an export into a draft without saving anything', async () => {
    const token = await company();
    const { body } = await upload(token, EXPORT).expect(200);
    expect(body.title).toBe('رحلة');
    expect(body.messages).toHaveLength(2);
    expect(body.files).toMatchObject([{ name: 'photo.jpg', contentType: 'image/jpeg' }]);
    expect(body.skipped).toEqual(['run.exe']);
    expect(body.contacts).toEqual([{ name: 'Mama', phone: '+90 531 000 00 00' }]);
    expect(body.amounts).toMatchObject([{ amount: 100, currency: 'EGP', ticketPrice: true }]);
    const tickets = await http().get('/tickets').set(as(token)).expect(200);
    expect(tickets.body.items).toEqual([]);
  });

  it('refuses other files, editors and visitors', async () => {
    const token = await company();
    expect((await upload(token, Buffer.from('nope')).expect(400)).body.code).toBe('IMPORT_INVALID');
    const empty = await upload(token, zipOf({ 'a.jpg': 'x' })).expect(400);
    expect(empty.body.code).toBe('IMPORT_NO_CHAT');
    await upload(await editorOf(token), EXPORT).expect(403);
    await http().post('/imports/whatsapp').expect(401);
  });

  it('imports a chat once, keeping senders, times and order', async () => {
    const token = await company();
    const id = await ticket(token);
    const path = `/tickets/${id}/messages/import`;
    const sentAt = '2026-12-13T10:00:00.000Z';
    // Long enough to pass the default body limit of 100 kB.
    const long = Array.from({ length: 40 }, () => ({
      author: 'Sami',
      body: 'x'.repeat(4000),
      sentAt: '2026-12-14T09:00:00.000Z',
    }));
    const messages = [
      { author: 'ali', body: 'first', sentAt },
      { author: 'Sami', body: 'second', sentAt },
      ...long,
    ];

    await post(await editorOf(token), path, { messages }, 403);
    await post(await company(), path, { messages }, 404);
    expect(await post(token, path, { messages })).toEqual({ imported: 42 });
    expect((await post(token, path, { messages }, 409)).code).toBe('CHAT_ALREADY_IMPORTED');

    const { body } = await http()
      .get(`/tickets/${id}/messages?limit=10&sort=created&order=asc`)
      .set(as(token))
      .expect(200);
    expect(body.items[0]).toMatchObject({
      body: 'first',
      imported: true,
      author: { name: 'ali' },
      createdAt: sentAt,
    });
    expect(body.items[1].author.name).toBe('Sami');
  });

  it('gives a matched sender their account, and refuses anyone outside the team', async () => {
    const token = await company();
    const editor = await editorOf(token);
    const me = await http().get('/auth/me').set(as(editor)).expect(200);
    const outsider = await http()
      .get('/auth/me')
      .set(as(await company()))
      .expect(200);
    const id = await ticket(token);
    const path = `/tickets/${id}/messages/import`;
    const message = { author: 'Sami', body: 'hi', sentAt: '2026-12-13T10:00:00.000Z' };

    const refused = { messages: [{ ...message, userId: outsider.body.user.id }] };
    expect((await post(token, path, refused, 400)).code).toBe('IMPORT_UNKNOWN_SENDER');
    await post(token, path, { messages: [{ ...message, userId: me.body.user.id }] });

    const { body } = await http().get(`/tickets/${id}/messages`).set(as(editor)).expect(200);
    expect(body.items[0]).toMatchObject({
      imported: true,
      mapped: true,
      author: { id: me.body.user.id, name: 'Editor' },
    });
  });

  it('keeps the replies marked in the preview, earlier messages only', async () => {
    const token = await company();
    const id = await ticket(token);
    const path = `/tickets/${id}/messages/import`;
    const at = '2026-12-13T10:00:00.000Z';
    const line = (body: string, replyTo?: number) => ({ author: 'ali', body, sentAt: at, replyTo });

    // Itself, a later message or one that is not there: none can be answered.
    await post(token, path, { messages: [line('a', 0)] }, 400);
    await post(token, path, { messages: [line('a', 1), line('b')] }, 400);
    await post(token, path, { messages: [line('a'), line('b', 5)] }, 400);

    await post(token, path, { messages: [line('Weight?'), line('12 kg', 0), line('Thanks', 1)] });
    const { body } = await http()
      .get(`/tickets/${id}/messages?limit=10&sort=created&order=asc`)
      .set(as(token))
      .expect(200);
    expect(body.items.map((m: { replyTo: { body: string } | null }) => m.replyTo?.body)).toEqual([
      undefined,
      'Weight?',
      '12 kg',
    ]);
    expect(body.items[1].replyTo).toMatchObject({
      id: body.items[0].id,
      author: 'ali',
      thumbnail: null,
    });
  });

  it('lets an owner link messages of a chat imported earlier', async () => {
    const token = await company();
    const id = await ticket(token);
    const at = '2026-12-13T10:00:00.000Z';
    const messages = ['Weight?', '12 kg', 'Thanks'].map((body) => ({
      author: 'ali',
      body,
      sentAt: at,
    }));
    await post(token, `/tickets/${id}/messages/import`, { messages });
    await post(token, `/tickets/${id}/messages`, { body: 'Written here' });
    const { body } = await http()
      .get(`/tickets/${id}/messages?limit=10&sort=created&order=asc`)
      .set(as(token))
      .expect(200);
    const [weight, kilos, thanks, written] = body.items as { id: string }[];
    const link = (messageId: string, replyToId: string | null, status = 200, who = token) =>
      http()
        .patch(`/tickets/${id}/messages/${messageId}/reply`)
        .set(as(who))
        .send({ replyToId })
        .expect(status);

    const linked = await link(kilos.id, weight.id);
    expect(linked.body.replyTo).toMatchObject({ id: weight.id, body: 'Weight?', author: 'ali' });
    await link(thanks.id, kilos.id);
    const page = await http().get(`/tickets/${id}/messages?sort=created&order=asc`).set(as(token));
    expect(page.body.items[2].replyTo.id).toBe(kilos.id);

    // Not for editors, not a later or own message, not a message written in the app.
    await link(kilos.id, weight.id, 403, await editorOf(token));
    expect((await link(weight.id, kilos.id, 400)).body.code).toBe('IMPORT_INVALID_REPLY');
    expect((await link(weight.id, weight.id, 400)).body.code).toBe('IMPORT_INVALID_REPLY');
    expect((await link(written.id, weight.id, 409)).body.code).toBe('MESSAGE_NOT_IMPORTED');
    expect((await link(kilos.id, randomUUID(), 404)).body.code).toBe('REPLY_TARGET_NOT_FOUND');
    expect((await link(randomUUID(), weight.id, 404)).body.code).toBe('MESSAGE_NOT_FOUND');
    await link(kilos.id, weight.id, 404, await company());

    const cleared = await link(kilos.id, null);
    expect(cleared.body.replyTo).toBeNull();
  });

  it('adds the chat to a shipment and prices it in the currency of the chat', async () => {
    const token = await company();
    const { body } = await http()
      .get(`/tickets/${await ticket(token)}`)
      .set(as(token))
      .expect(200);
    const customer = await post(token, '/customers', { name: 'Ola' });
    const category = await post(token, '/categories', { name: `Clothes ${uniq()}` });
    const shipment = await post(token, '/shipments', {
      customerId: customer.id,
      ticketLegId: body.legs[0].id,
      items: [{ categoryId: category.id, quantity: 20, weightKg: 6.25 }],
    });

    const messages = [{ author: 'ali', body: 'first', sentAt: '2026-12-13T10:00:00.000Z' }];
    const path = `/shipments/${shipment.id}/messages/import`;
    await post(await editorOf(token), path, { messages }, 403);
    expect(await post(token, path, { messages })).toEqual({ imported: 1 });
    expect((await post(token, path, { messages }, 409)).code).toBe('CHAT_ALREADY_IMPORTED');

    const price = await http()
      .put(`/shipments/${shipment.id}/pricing`)
      .set(as(token))
      .send({
        currency: 'EGP',
        overrides: [{ categoryId: category.id, unit: 'kg', amount: 55000 }],
        adjustments: [{ label: 'Commission', amount: 100000 }],
      })
      .expect(200);
    expect(price.body).toMatchObject({ currency: 'EGP', total: 443750 });
  });
});
