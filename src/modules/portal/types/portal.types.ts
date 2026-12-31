import type { FlightSummary } from '../../../common/travel/flight-summary.js';
import type { PaymentStatus, PriceUnit, ShipmentStatus } from '../../../database/models/index.js';

/** Deliberately separate from the staff view: no traveler, capacity, staff notes or staff names. */
export interface PortalShipmentView {
  id: string;
  number: number;
  status: ShipmentStatus;
  paymentStatus: PaymentStatus;
  flight: FlightSummary;
  delivery: {
    countryCode: string | null;
    city: string | null;
    line: string | null;
    phone: string | null;
  };
  items: { categoryName: string; description: string | null; quantity: number; weightKg: number }[];
  goods: { productName: string; unit: PriceUnit; quantity: number; weightKg: number | null }[];
  weightKg: number;
  createdAt: Date;
  /** Only on the single-shipment view. */
  history?: { status: ShipmentStatus; changedAt: Date }[];
}
