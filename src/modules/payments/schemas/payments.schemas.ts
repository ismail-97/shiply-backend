import { z } from 'zod';
import { CURRENCIES } from '../../../common/currencies.js';
import { optionalText } from '../../../common/master-data/schemas/master.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';

const currency = z.enum(CURRENCIES);

export const rateSchema = z
  .object({ from: currency, to: currency, rate: z.number().min(0.00000001).max(1_000_000_000) })
  .refine((r) => r.from !== r.to, 'A rate needs two currencies');

export const createPaymentSchema = z.object({
  amount: z.number().int().min(1).max(1_000_000_000_000),
  currency,
  /** Confirmed by the person: needed towards the invoice and the company currency. */
  rates: z.array(rateSchema).max(3).default([]),
  paidOn: z.iso.date(),
  note: optionalText(500),
});

export const voidPaymentSchema = z.object({ reason: z.string().trim().min(1).max(500) });

export const listPaymentsQuerySchema = listQuerySchema(['paid', 'created'] as const).extend({
  shipmentId: z.uuid().optional(),
  orderId: z.uuid().optional(),
});

export const latestRateQuerySchema = z.object({ from: currency, to: currency });

export type CreatePaymentDto = z.infer<typeof createPaymentSchema>;
export type VoidPaymentDto = z.infer<typeof voidPaymentSchema>;
export type ListPaymentsQuery = z.infer<typeof listPaymentsQuerySchema>;
export type LatestRateQuery = z.infer<typeof latestRateQuerySchema>;
