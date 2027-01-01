import { z } from 'zod';
import { CURRENCIES } from '../../../common/currencies.js';
import {
  archivedFilter,
  optionalText,
} from '../../../common/master-data/schemas/master.schemas.js';
import { goodsQuantity, pieceAmount } from '../../../common/money/money.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';
import { PAYMENT_STATUSES, SHIPMENT_STATUSES } from '../../../database/models/index.js';
import { rateSchema } from '../../payments/schemas/payments.schemas.js';

const itemSchema = z.object({
  categoryId: z.uuid(),
  description: optionalText(300),
  quantity: z.number().int().min(1).max(100_000),
  /** Weight of the whole line. */
  weightKg: z.number().positive().max(999_999).multipleOf(0.01),
});

const items = z.array(itemSchema).max(50);

/** What one piece or kg was bought for. */
const goodsCostSchema = z.object({
  amount: pieceAmount,
  currency: z.enum(CURRENCIES),
  /** Needed when the currency is not the company's. */
  rate: rateSchema.nullish(),
});

const goodsLineSchema = z.object({
  /** The line it was, on an update. Without it the line is new. */
  id: z.uuid().optional(),
  productId: z.uuid(),
  quantity: goodsQuantity,
  /** Weight of the whole line. Goods counted in kg weigh their quantity instead. */
  weightKg: z.number().positive().max(999_999).multipleOf(0.01).nullish(),
  /** One piece or kg, in `goods.currency`. */
  price: pieceAmount,
  /** Owner and admin only. Left out, the line keeps the cost it has. */
  cost: goodsCostSchema.nullable().optional(),
});

const goods = z.object({
  /** What they are sold in, and with them the whole shipment. */
  currency: z.enum(CURRENCIES),
  lines: z
    .array(goodsLineSchema)
    .max(50)
    .refine((lines) => {
      const ids = lines.flatMap((l) => l.id ?? []);
      return new Set(ids).size === ids.length;
    }, 'Line repeated'),
});

export const setGoodsCostSchema = z.object({ cost: goodsCostSchema.nullable() });

export const priceCurrencyQuerySchema = z.object({ customerId: z.uuid().optional() });

/** User ids of team members. Left out on an update, the shipment keeps the ones it has. */
const assigneeIds = z
  .array(z.uuid().toLowerCase())
  .max(50)
  .transform((ids) => [...new Set(ids)]);

const fields = {
  customerId: z.uuid(),
  ticketLegId: z.uuid(),
  /** One of the customer's addresses and phones; copied onto the shipment. Null clears it. */
  addressId: z.uuid().nullable().optional(),
  phoneId: z.uuid().nullable().optional(),
  notes: optionalText(2000),
  assigneeIds: assigneeIds.optional(),
  goods: goods.optional(),
};

/** Comma-separated in the query string, e.g. `status=drafted,prepared`. */
const listOf = <T extends z.ZodType<unknown, string>>(item: T) =>
  z
    .string()
    .max(2000)
    .transform((v) => [...new Set(v.split(','))])
    .pipe(z.array(item).max(50));

/** Bounded, so the day after it is always one that Postgres can read. */
const flightDate = z.iso.date().refine((v) => v >= '1900' && v < '2200', 'Out of range');

const idFilters = {
  flightId: listOf(z.uuid()).optional(),
  travelerId: listOf(z.uuid()).optional(),
  /** User ids. */
  assigneeId: listOf(z.uuid()).optional(),
};

export const listShipmentsQuerySchema = listQuerySchema(['created', 'number'] as const)
  .extend({
    ...idFilters,
    archived: archivedFilter,
    status: listOf(z.enum(SHIPMENT_STATUSES)).optional(),
    paymentStatus: listOf(z.enum(PAYMENT_STATUSES)).optional(),
    customerId: z.uuid().optional(),
    ticketLegId: z.uuid().optional(),
    /** With `assigneeId`: assigned to one of them, or to nobody. */
    unassigned: z.stringbool().optional(),
    /** Departure days at the airport, both included. */
    departsFrom: flightDate.optional(),
    departsTo: flightDate.optional(),
  })
  .refine((v) => !v.departsFrom || !v.departsTo || v.departsFrom <= v.departsTo, {
    path: ['departsTo'],
    message: 'Must not be before departsFrom',
  });

export const filterLabelsQuerySchema = z.object(idFilters);

export const legOptionsQuerySchema = listQuerySchema(['departs'] as const).extend({
  when: z.enum(['upcoming', 'all']).default('upcoming'),
});

export const assigneeOptionsQuerySchema = listQuerySchema(['name'] as const);

export const createShipmentSchema = z.object({ ...fields, items: items.default([]) });

export const updateShipmentSchema = z
  .object({ ...fields, items })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');

export const changeStatusSchema = z.object({ status: z.enum(SHIPMENT_STATUSES) });

/** The same change for many shipments. What is left out stays as it is. */
export const bulkUpdateSchema = z
  .object({
    ids: z
      .array(z.uuid().toLowerCase())
      .min(1)
      .max(100)
      .transform((ids) => [...new Set(ids)]),
    status: z.enum(SHIPMENT_STATUSES).optional(),
    assignees: z
      .discriminatedUnion('mode', [
        z.object({ mode: z.literal('add'), userIds: assigneeIds.refine((ids) => ids.length > 0) }),
        /** With nobody, it clears them. */
        z.object({ mode: z.literal('replace'), userIds: assigneeIds }),
      ])
      .optional(),
  })
  .refine((v) => v.status || v.assignees, 'Nothing to change');

export type ListShipmentsQuery = z.infer<typeof listShipmentsQuerySchema>;
export type FilterLabelsQuery = z.infer<typeof filterLabelsQuerySchema>;
export type AssigneeOptionsQuery = z.infer<typeof assigneeOptionsQuerySchema>;
export type LegOptionsQuery = z.infer<typeof legOptionsQuerySchema>;
export type CreateShipmentDto = z.infer<typeof createShipmentSchema>;
export type UpdateShipmentDto = z.infer<typeof updateShipmentSchema>;
export type ChangeStatusDto = z.infer<typeof changeStatusSchema>;
export type BulkUpdateDto = z.infer<typeof bulkUpdateSchema>;
export type ItemInput = z.infer<typeof itemSchema>;
export type GoodsInput = z.infer<typeof goodsLineSchema>;
export type GoodsCostInput = z.infer<typeof goodsCostSchema>;
export type SetGoodsCostDto = z.infer<typeof setGoodsCostSchema>;
export type PriceCurrencyQuery = z.infer<typeof priceCurrencyQuerySchema>;
