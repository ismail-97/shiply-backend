import { findAmounts } from './amounts.js';
import { parseAttachments, parseChat } from './chat.js';
import { parseItinerary } from './itinerary.js';
import { findShipmentInfo } from './shipment.js';
import { parseVcard } from './vcard.js';

const CHAT = [
  '12/8/26, 23:52 - Messages and calls are end-to-end encrypted.',
  '12/8/26, 23:52 - Sami was added.',
  '12/9/26, 00:37 - ali: DOC-1.pdf (file attached)',
  '12/9/26, 00:37 - ali: her mother',
  '12/11/26, 21:29 - ali: هتديها 2000 جنيه كاش <This message was edited>',
  '12/13/26, 21:30 - Sami Two: *150 جنيه إكرامية عامل*',
  '12/14/26, 11:43 - ali: المصاريف:',
  '',
  '11000 جنيه تيكيت',
  '150 جنيه اكرامية عامل',
  '',
  'المجموع 11150 جنيه',
  '12/14/26, 11:44 - ali: الوارد:',
  '2870 جنيه منى',
].join('\n');

describe('WhatsApp export parsing', () => {
  const messages = parseChat(CHAT);

  it('keeps what people wrote, with sender and time', () => {
    expect(messages).toHaveLength(5);
    expect(messages[0]).toEqual({ author: 'ali', sentAt: '2026-12-09T00:37', body: 'her mother' });
    expect(messages[1].body).toBe('هتديها 2000 جنيه كاش');
    expect(messages[3].body).toContain('\n11000 جنيه تيكيت\n');
  });

  it('drops the notices of deleted messages', () => {
    const text = [
      '12/9/26, 00:37 - ali: You deleted this message',
      '12/9/26, 00:38 - Sami: This message was deleted',
      '12/9/26, 00:39 - Sami: لقد حذفت هذه الرسالة',
      '12/9/26, 00:40 - ali: Bu mesajı sildiniz',
      '12/9/26, 00:41 - ali: kept',
    ].join('\n');
    expect(parseChat(text).map((m) => m.body)).toEqual(['kept']);
  });

  it('says who sent each attached file, and when', () => {
    expect(parseAttachments(CHAT)).toEqual([
      { name: 'DOC-1.pdf', author: 'ali', sentAt: '2026-12-09T00:37' },
    ]);
    expect(
      parseAttachments('[13/12/2026, 9:05:10\u202fPM] Sami: <attached: 00001-PHOTO.jpg>'),
    ).toEqual([{ name: '00001-PHOTO.jpg', author: 'Sami', sentAt: '2026-12-13T21:05' }]);
    expect(parseAttachments('12/9/26, 00:37 - ali: <Media omitted>')).toEqual([]);
  });

  it('reads day-first dates and the iOS layout', () => {
    const [m] = parseChat('[13/12/2026, 9:05:10\u202fPM] Sami: hello');
    expect(m).toEqual({ author: 'Sami', sentAt: '2026-12-13T21:05', body: 'hello' });
  });

  it('separates listed expenses from other amounts and ignores income', () => {
    const { amounts, statedTotal } = findAmounts(messages);
    expect(statedTotal).toBe(11150);
    expect(amounts.map((a) => [a.amount, a.listed, a.ticketPrice, a.repeats])).toEqual([
      [2000, false, false, false],
      [150, false, false, true],
      [11000, true, true, false],
      [150, true, false, false],
    ]);
  });

  it('reads a Trip.com itinerary', () => {
    const itinerary = parseItinerary(
      [
        'MONA (First name) SAMIR (Last name)',
        'Economy 077-1234567890 ABC123',
        'Departure 2\u223600 PM, December 13, 2026, Istanbul Airport',
        'Arrival 3\u223620 PM, December 13, 2026, Cairo International Airport T3',
        'Airline EgyptAir MS738',
        'MONA SAMIR (Adults)',
        'Checked baggage 2 pieces per person, 23 kg each',
      ].join('\n'),
    );
    expect(itinerary).toMatchObject({
      passenger: 'Mona Samir',
      bookingRef: 'ABC123',
      ticketNumber: '077-1234567890',
      allowances: [{ kind: 'checked', pieces: 2, maxWeightKg: 23 }],
      legs: [
        {
          flightNumber: 'MS738',
          airlineName: 'EgyptAir',
          originAirport: 'IST',
          destinationAirport: 'CAI',
          departsAt: '2026-12-13T14:00',
          arrivesAt: '2026-12-13T15:20',
        },
      ],
    });
    expect(parseItinerary('An invoice')).toBeNull();
  });

  it('reads contact cards', () => {
    const card = 'BEGIN:VCARD\nFN:Mama\nTEL;waid=905:+90 531 000 00 00\nEND:VCARD';
    expect(parseVcard(card)).toEqual([{ name: 'Mama', phone: '+90 531 000 00 00' }]);
  });
});

describe('goods chat', () => {
  const messages = [
    'الوزن 2350 جرام',
    '+3900',
    'الوزن 6250 جرام',
    '20 قطعة * 50 جنيه عمولة\n6250 جرام * 550 جنيه',
    'الحساب 4435 جنيه',
    'ضيف ع الحساب 450 ليرة مرتجع',
  ].map((body) => ({ author: 'ali', sentAt: '2026-12-14T11:36', body }));

  it('reads pieces, the last weight, the stated account and each charge', () => {
    const info = findShipmentInfo(messages);
    expect(info).toMatchObject({
      pieces: 20,
      weightKg: 6.25,
      statedTotal: { amount: 4435, currency: 'EGP' },
    });
    expect(info.charges.map((c) => [c.amount, c.currency, c.pieces, c.weightKg])).toEqual([
      [50, 'EGP', 20, null],
      [550, 'EGP', null, 6.25],
      [450, 'TRY', null, null],
    ]);
  });
});
