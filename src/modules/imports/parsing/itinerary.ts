import type { Allowance, Itinerary, Leg } from '../types/imports.types.js';

// Airports these flights normally use. Anything else is left for the person to fill in.
const AIRPORTS: [RegExp, string, string, string][] = [
  [/sabiha/i, 'Istanbul', 'TR', 'SAW'],
  [/istanbul/i, 'Istanbul', 'TR', 'IST'],
  [/cairo/i, 'Cairo', 'EG', 'CAI'],
  [/borg|alexandria/i, 'Alexandria', 'EG', 'HBE'],
  [/sphinx/i, 'Giza', 'EG', 'SPX'],
  [/antalya/i, 'Antalya', 'TR', 'AYT'],
  [/esenbo|ankara/i, 'Ankara', 'TR', 'ESB'],
];
const MONTHS = 'january february march april may june july august september october november'
  .split(' ')
  .concat('december');
const WHEN = String.raw`(\d{1,2}):(\d{2})\s*([AP]M), (\p{L}+) (\d{1,2}), (\d{4}), (.+)`;
const SEGMENT = new RegExp(
  String.raw`Departure ${WHEN}\nArrival ${WHEN}\nAirline (.+?) ([A-Z][A-Z0-9]|[0-9][A-Z]) ?(\d{1,4})`,
  'giu',
);
const KINDS: [string, Allowance['kind']][] = [
  ['Checked baggage', 'checked'],
  ['Carry-on baggage', 'cabin'],
  ['Personal item', 'personal'],
];

const pad = (n: number | string) => String(n).padStart(2, '0');

function place(name: string) {
  const known = AIRPORTS.find(([pattern]) => pattern.test(name));
  if (!known) return { city: name.trim().slice(0, 100), country: null, airport: null };
  return { city: known[1], country: known[2], airport: known[3] };
}

function localTime(m: string[]): string | null {
  const [hour, minute, half, month, day, year] = m;
  const monthNumber = MONTHS.indexOf(month.toLowerCase()) + 1;
  if (!monthNumber) return null;
  const h = (Number(hour) % 12) + (half.toUpperCase() === 'PM' ? 12 : 0);
  return `${year}-${pad(monthNumber)}-${pad(day)}T${pad(h)}:${minute}`;
}

/** Reads a Trip.com itinerary. Returns null for a document with no flight it understands. */
export function parseItinerary(raw: string): Itinerary | null {
  // Trip.com writes times with a "ratio" sign instead of a colon.
  const text = raw.replace(/\u2236/g, ':').replace(/\r/g, '');
  const legs: Leg[] = [...text.matchAll(SEGMENT)].slice(0, 2).map((m) => {
    const from = place(m[7]);
    const to = place(m[14]);
    return {
      flightNumber: `${m[16]}${m[17]}`.toUpperCase(),
      airlineName: m[15].trim(),
      originCity: from.city,
      originCountry: from.country,
      originAirport: from.airport,
      destinationCity: to.city,
      destinationCountry: to.country,
      destinationAirport: to.airport,
      departsAt: localTime(m.slice(1, 7)),
      arrivesAt: localTime(m.slice(8, 14)),
    };
  });
  if (legs.length === 0) return null;

  const booking = /(\d{3}-\d{10})\s+([A-Z0-9]{6})\b/.exec(text);
  const passenger = /^([A-Z][A-Z' -]+?) \(Adults?\)/m.exec(text)?.[1];
  const allowances = KINDS.flatMap(([label, kind]) => {
    const found = new RegExp(`${label} (\\d+) pieces? per person, (\\d+) kg`, 'i').exec(text);
    return found ? [{ kind, pieces: Number(found[1]), maxWeightKg: Number(found[2]) }] : [];
  });
  return {
    passenger: passenger?.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) ?? null,
    bookingRef: booking?.[2] ?? null,
    ticketNumber: booking?.[1] ?? null,
    legs,
    allowances,
  };
}
