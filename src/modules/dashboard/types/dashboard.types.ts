import type { StockTotals } from '../../../common/stock/stock-ledger.service.js';
import type { ShipmentStatus } from '../../../database/models/index.js';

export interface DashboardFlight {
  id: string;
  flightNumber: string;
  airlineName: string;
  originCountry: string;
  originCity: string;
  destinationCountry: string;
  destinationCity: string;
  /** Airport wall-clock time, `YYYY-MM-DDTHH:mm`. */
  departsAt: string;
  travelers: number;
  shipments: number;
  loadKg: number;
  capacityKg: number;
}

/** Delivered shipments are left out: that count only ever grows. */
export type OpenStatus = Exclude<ShipmentStatus, 'delivered'>;

/** Still to be paid, per currency: nothing is converted at a rate nobody entered. */
export interface Owed {
  /** In minor units. */
  amounts: { currency: string; amount: number }[];
  /** Shipments left out because something in them has no price. */
  unpriced: number;
}

export interface ToCollect {
  payments: { unpaid: number; partial: number };
  owed: { unpaid: Owed; partial: Owed };
}

/** `payments` counts live shipments with no payment, drafts left out, or only part of it. */
export interface DashboardView extends ToCollect {
  /** Today's flights and every later one, soonest first (today's may have left already). */
  soon: DashboardFlight[];
  /** The last flights before today, newest first. */
  recent: DashboardFlight[];
  byStatus: Record<OpenStatus, number>;
  /** The same of orders from the stock. Null for those who may not see them. */
  orders: ToCollect | null;
  /** What is in stock right now. Null for those who may not see it. */
  stock: StockTotals | null;
}
