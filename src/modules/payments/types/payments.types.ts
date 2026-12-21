import type { ConfirmedRate } from '../../../database/models/index.js';

export interface PaymentView {
  id: string;
  shipment: { id: string; number: number; customerName: string };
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
