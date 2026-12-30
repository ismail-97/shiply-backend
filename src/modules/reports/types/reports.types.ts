/** Why a trip has no profit figure yet. */
export type Missing = 'NO_COST' | 'NO_SHARE' | 'NO_RATE' | 'NO_GOODS_COST';

/** All amounts are minor units of the company's base currency. */
export interface TripReport {
  ticketId: string;
  travelerName: string;
  bookingRef: string | null;
  /** Outbound departure, airport wall-clock time. */
  departsAt: string;
  route: string;
  shipments: number;
  /** Shipments with no payment yet: not part of the revenue. */
  awaiting: number;
  revenue: number;
  collected: number;
  ticketShare: number;
  /** Spent on the ticket itself. */
  otherCosts: number;
  /** Spent on its shipments, paid for or not. */
  shipmentCosts: number;
  /** What the resold goods were bought for, on shipments that count as revenue. */
  goodsCosts: number;
  /** Null while something is missing. */
  profit: number | null;
  missing: Missing[];
}

export interface TripShipment {
  id: string;
  number: number;
  customerName: string;
  /** In the invoice's own currency, with the costs on top; null until the first payment. */
  invoiced: { currency: string; total: number | null; paid: number } | null;
  /** What it would cost today, while there is no invoice. */
  estimate: { currency: string; total: number | null } | null;
  /** Spent on it, in the base currency. Leaves out amounts that still need a rate. */
  costs: number;
}

export type TripDetail = TripReport & { baseCurrency: string; items: TripShipment[] };

/** Totals cover complete trips only; `incomplete` counts the ones left out. */
export interface MonthReport {
  month: string;
  trips: number;
  incomplete: number;
  awaiting: number;
  revenue: number;
  collected: number;
  ticketShare: number;
  otherCosts: number;
  shipmentCosts: number;
  goodsCosts: number;
  profit: number;
}
