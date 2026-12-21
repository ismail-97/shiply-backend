import { z } from 'zod';
import { CURRENCIES } from '../../../common/currencies.js';
import { archivedFilter, nameField } from '../../../common/master-data/schemas/master.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';
import { PRICE_UNITS } from '../../../database/models/index.js';

export const amountField = z.number().int().min(0).max(1_000_000_000_000);
const country = z
  .string()
  .trim()
  .length(2)
  .transform((v) => v.toUpperCase());

export const listPriceListsQuerySchema = listQuerySchema(['name', 'created'] as const).extend({
  archived: archivedFilter,
});

export const createPriceListSchema = z.object({
  name: nameField,
  currency: z.enum(CURRENCIES),
  isDefault: z.boolean().default(false),
});

/** The currency is fixed: versions and hand-entered prices are amounts in it. */
export const updatePriceListSchema = z
  .object({ name: nameField, isDefault: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

const priceItem = z
  .object({
    categoryId: z.uuid().nullable().default(null),
    originCountry: country.nullable().default(null),
    destinationCountry: country.nullable().default(null),
    unit: z.enum(PRICE_UNITS),
    amount: amountField,
  })
  .refine((i) => (i.originCountry === null) === (i.destinationCountry === null), {
    path: ['destinationCountry'],
    message: 'A route needs both countries',
  });

export const createVersionSchema = z.object({
  effectiveFrom: z.iso.date(),
  items: z
    .array(priceItem)
    .min(1)
    .max(200)
    .refine(
      (items) =>
        new Set(items.map((i) => `${i.categoryId}|${i.originCountry}|${i.destinationCountry}`))
          .size === items.length,
      'A category and route appear twice',
    ),
});

export const versionsQuerySchema = listQuerySchema(['effective'] as const);

export const assignPriceListSchema = z.object({ priceListId: z.uuid().nullable() });

export const manualPricingSchema = z.object({
  /** Which currency the amounts are in; the shipment's current one when left out. */
  currency: z.enum(CURRENCIES).optional(),
  overrides: z
    .array(z.object({ categoryId: z.uuid(), unit: z.enum(PRICE_UNITS), amount: amountField }))
    .max(50)
    .refine((o) => new Set(o.map((x) => x.categoryId)).size === o.length, 'Category repeated')
    .default([]),
  adjustments: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(100),
        amount: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000),
      }),
    )
    .max(20)
    .default([]),
});

export type ListPriceListsQuery = z.infer<typeof listPriceListsQuerySchema>;
export type CreatePriceListDto = z.infer<typeof createPriceListSchema>;
export type UpdatePriceListDto = z.infer<typeof updatePriceListSchema>;
export type CreateVersionDto = z.infer<typeof createVersionSchema>;
export type VersionsQuery = z.infer<typeof versionsQuerySchema>;
export type AssignPriceListDto = z.infer<typeof assignPriceListSchema>;
export type ManualPricingDto = z.infer<typeof manualPricingSchema>;
