import type { ShipmentStatus } from '../../../database/models/index.js';

export interface DashboardFlight {
  id: string;
  flightNumber: string;
  airlineName: string;
  originCity: string;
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

export interface DashboardView {
  /** Today's flights and every later one, soonest first (today's may have left already). */
  soon: DashboardFlight[];
  /** The last flights before today, newest first. */
  recent: DashboardFlight[];
  byStatus: Record<OpenStatus, number>;
  /** Live shipments with no payment, drafts left out, or only part of it. */
  payments: { unpaid: number; partial: number };
}
