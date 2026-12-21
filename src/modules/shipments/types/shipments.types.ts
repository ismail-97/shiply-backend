import type { FlightSummary } from '../../../common/travel/flight-summary.js';
import type { PaymentStatus, ShipmentStatus } from '../../../database/models/index.js';

export interface LegView {
  id: string;
  travelerName: string;
  flight: FlightSummary;
  capacityKg: number;
  /** Weight of all live shipments on the leg; above capacity means overbooked. */
  loadKg: number;
}

export interface ShipmentItemView {
  id: string;
  categoryId: string;
  categoryName: string;
  description: string | null;
  quantity: number;
  weightKg: number;
}

export interface DeliveryView {
  countryCode: string | null;
  city: string | null;
  line: string | null;
  notes: string | null;
  phone: string | null;
}

export interface StatusChangeView {
  from: ShipmentStatus | null;
  to: ShipmentStatus;
  changedAt: Date;
  changedBy: string;
}

export interface ShipmentView {
  id: string;
  number: number;
  status: ShipmentStatus;
  paymentStatus: PaymentStatus;
  /** An invoice exists: items, weights, customer and price can no longer change. */
  priceLocked: boolean;
  customer: { id: string; name: string };
  leg: LegView;
  delivery: DeliveryView;
  notes: string | null;
  items: ShipmentItemView[];
  weightKg: number;
  createdAt: Date;
  archivedAt: Date | null;
  /** Only on the single-shipment view. */
  history?: StatusChangeView[];
}
