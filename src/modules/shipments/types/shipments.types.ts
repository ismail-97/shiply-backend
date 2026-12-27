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

/** `id` is the user's id. */
export interface AssigneeView {
  id: string;
  name: string;
}

export interface ShipmentAssigneeView extends AssigneeView {
  avatarUrl: string | null;
}

export interface FilterLabelsView {
  flights: FlightSummary[];
  travelers: { id: string; name: string }[];
  assignees: AssigneeView[];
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
  assignees: ShipmentAssigneeView[];
  delivery: DeliveryView;
  notes: string | null;
  items: ShipmentItemView[];
  weightKg: number;
  createdAt: Date;
  archivedAt: Date | null;
  /** Only on the single-shipment view. */
  history?: StatusChangeView[];
}
