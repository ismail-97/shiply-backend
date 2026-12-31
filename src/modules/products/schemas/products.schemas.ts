import { z } from 'zod';
import { CURRENCIES } from '../../../common/currencies.js';
import { archivedFilter, nameField } from '../../../common/master-data/schemas/master.schemas.js';
import { PRICE_UNITS } from '../../../database/models/index.js';
import { pieceAmount } from '../../../common/money/money.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';

export const listProductsQuerySchema = listQuerySchema(['name', 'created'] as const).extend({
  archived: archivedFilter,
});

const money = z.object({ amount: pieceAmount, currency: z.enum(CURRENCIES) });

/** Usual figures of one piece, or of one kg. They fill in a new line on a shipment and change nothing old. */
export const createProductSchema = z.object({
  name: nameField,
  /** What it is bought and sold in. */
  unit: z.enum(PRICE_UNITS).optional(),
  cost: money.nullish(),
  price: money.nullish(),
  weightKg: z.number().positive().max(9_999).multipleOf(0.001).nullish(),
});

export const updateProductSchema = createProductSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export type ListProductsQuery = z.infer<typeof listProductsQuerySchema>;
export type CreateProductDto = z.infer<typeof createProductSchema>;
export type UpdateProductDto = z.infer<typeof updateProductSchema>;
