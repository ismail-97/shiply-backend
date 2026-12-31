import type { ConfirmedRate, PaymentKind } from '../../../database/models/index.js';

interface PaidFor {
  id: string;
  number: number;
  customerName: string;
}

/** For a shipment or for an order, never both. */
export interface PaymentView {
  id: string;
  /** A refund is money given back; amounts are positive either way. */
  kind: PaymentKind;
  shipment: PaidFor | null;
  order: PaidFor | null;
  amount: number;
  currency: string;
  /** What it settled, in `invoiceCurrency`. */
  invoiceAmount: number;
  invoiceCurrency: string;
  baseAmount: number;
  baseCurrency: string;
  rates: ConfirmedRate[];
  paidOn: string;
  note: string | null;
  createdBy: string;
  createdAt: Date;
  voided: { at: Date; by: string; reason: string } | null;
}
