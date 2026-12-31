import type { PaymentStatus, PriceUnit } from '../../database/models/index.js';

export interface QuoteLine {
  /** `goods` were bought to be resold: `categoryName` is the product, priced per piece or kg of its quantity. */
  kind: 'item' | 'goods';
  /** Null for goods, and on a frozen invoice, which is a copy and references nothing. */
  categoryId: string | null;
  categoryName: string;
  description: string | null;
  quantity: number;
  /** Null for goods nobody weighed. */
  weightKg: number | null;
  unit: PriceUnit | null;
  unitAmount: number | null;
  /** Null when no price applies; such a shipment cannot take a payment. */
  amount: number | null;
  /** The price was entered by hand on this shipment. */
  manual: boolean;
}

/** A cost of the shipment, which the customer pays on top of the price. */
export interface QuoteCharge {
  label: string;
  /** Null when it was entered in another currency and no rate towards this one was confirmed. */
  amount: number | null;
}

/** A shipment's price at a glance. `total` is null while something in it has no price. */
export interface QuoteTotal {
  currency: string;
  locked: boolean;
  total: number | null;
}

/** What a shipment costs the customer, in minor units of `currency`. */
export interface QuoteView {
  currency: string;
  /** Frozen into an invoice by the first payment. */
  locked: boolean;
  invoiceNumber: number | null;
  lines: QuoteLine[];
  adjustments: { label: string; amount: number }[];
  /** Always the costs as they are now: they stay open after the invoice is frozen. */
  charges: QuoteCharge[];
  /** Lines, adjustments and charges. */
  total: number | null;
  paid: number;
  balance: number | null;
  paymentStatus: PaymentStatus;
}
