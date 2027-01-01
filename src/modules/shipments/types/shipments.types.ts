import type { FlightSummary } from '../../../common/travel/flight-summary.js';
import type {
  ConfirmedRate,
  PaymentStatus,
  PriceUnit,
  ShipmentStatus,
} from '../../../database/models/index.js';

export interface LegView {
  id: string;
  travelerName: string;
  flight: FlightSummary;
  capacityKg: number;
  /** Weight of all live shipments and stock on the leg; above capacity means overbooked. */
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

/** No cost here: this goes to roles that may not see it. */
export interface ShipmentGoodsView {
  id: string;
  productId: string;
  productName: string;
  unit: PriceUnit;
  quantity: number;
  /** Of the whole line. */
  weightKg: number | null;
  /** One piece or kg, in minor units of the shipment's `goodsCurrency`. */
  price: number;
}

/** Owner and admin only. */
export interface GoodsCostsView {
  baseCurrency: string;
  lines: {
    id: string;
    /** `amount` is one piece or kg, `baseAmount` the whole line. Null until someone fills it in. */
    cost: {
      amount: number;
      currency: string;
      rate: ConfirmedRate | null;
      baseAmount: number;
      baseCurrency: string;
    } | null;
  }[];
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
  /** Who wrote `notes`. Null without any, or when nobody knows. */
  notesBy: string | null;
  items: ShipmentItemView[];
  goods: ShipmentGoodsView[];
  goodsCurrency: string | null;
  /** What the customer owes for all of it, in minor units; `total` is null while a price is missing. */
  price: { currency: string; total: number | null };
  weightKg: number;
  createdAt: Date;
  archivedAt: Date | null;
  /** Only on the single-shipment view. */
  history?: StatusChangeView[];
}
