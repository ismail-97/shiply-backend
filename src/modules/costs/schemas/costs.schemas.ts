import { z } from 'zod';
import { CURRENCIES } from '../../../common/currencies.js';
import { archivedFilter } from '../../../common/master-data/schemas/master.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';
import { rateSchema } from '../../payments/schemas/payments.schemas.js';

export const createCostSchema = z.object({
  label: z.string().trim().min(1).max(120),
  amount: z.number().int().min(1).max(1_000_000_000_000),
  currency: z.enum(CURRENCIES),
  /** Needed when the currency is not the company's. */
  rate: rateSchema.nullish(),
  /** On a shipment priced in a third currency: the rate towards that one. */
  priceRate: rateSchema.nullish(),
});
export type CreateCostDto = z.infer<typeof createCostSchema>;

export const listCostsQuerySchema = listQuerySchema(['created'] as const).extend({
  archived: archivedFilter,
});
export type ListCostsQuery = z.infer<typeof listCostsQuerySchema>;
