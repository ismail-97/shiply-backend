export interface ImportedMessage {
  author: string;
  /** The phone's wall-clock time, `YYYY-MM-DDTHH:mm`; the export names no time zone. */
  sentAt: string;
  body: string;
}

/** A file line of the chat: who sent it and when. */
export interface ImportedAttachment {
  name: string;
  author: string;
  sentAt: string;
}

export interface Amount {
  /** In major units, as written in the chat. */
  amount: number;
  currency: string;
  label: string;
  /** The chat line it was read from. */
  line: string;
  author: string;
  sentAt: string;
  /** Part of the message that lists the expenses. */
  listed: boolean;
  ticketPrice: boolean;
  /** Same amount as a listed expense, so probably the same one. */
  repeats: boolean;
}

export interface Charge {
  amount: number;
  currency: string;
  line: string;
  author: string;
  sentAt: string;
  /** Set when the line multiplies the amount by a number of pieces or by a weight. */
  pieces: number | null;
  weightKg: number | null;
}

export interface ShipmentInfo {
  pieces: number | null;
  weightKg: number | null;
  statedTotal: { amount: number; currency: string } | null;
  charges: Charge[];
}

export interface Leg {
  flightNumber: string;
  airlineName: string;
  originCity: string;
  originCountry: string | null;
  originAirport: string | null;
  destinationCity: string;
  destinationCountry: string | null;
  destinationAirport: string | null;
  departsAt: string | null;
  arrivesAt: string | null;
}

export interface Allowance {
  kind: 'checked' | 'cabin' | 'personal';
  pieces: number;
  maxWeightKg: number;
}

export interface Itinerary {
  passenger: string | null;
  bookingRef: string | null;
  ticketNumber: string | null;
  legs: Leg[];
  allowances: Allowance[];
}

export interface ImportFile {
  name: string;
  contentType: string;
  size: number;
  /** The chat's sender of the file and the minute it was sent, when the chat names the file. */
  author: string | null;
  sentAt: string | null;
  /** Base64. The browser uploads the ones the person keeps through the usual attachment route. */
  data: string;
}

export interface ImportDraft {
  title: string;
  messages: ImportedMessage[];
  files: ImportFile[];
  skipped: string[];
  contacts: { name: string; phone: string }[];
  amounts: Amount[];
  /** The total the expense message states, to check against its lines. */
  statedTotal: number | null;
  itinerary: Itinerary | null;
  shipment: ShipmentInfo;
}
