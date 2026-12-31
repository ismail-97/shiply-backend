import { z } from 'zod';
import { CURRENCIES } from '../../../common/currencies.js';
import { optionalText } from '../../../common/master-data/schemas/master.schemas.js';
import { goodsQuantity, pieceAmount } from '../../../common/money/money.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';
import { LOSS_REASONS } from '../../../database/models/index.js';
import { rateSchema } from '../../payments/schemas/payments.schemas.js';

export const STOCK_STATES = ['on_way', 'available', 'finished'] as const;

export const listStockQuerySchema = listQuerySchema(['created', 'product'] as const).extend({
  /** Left out, all of them. */
  state: z.enum(STOCK_STATES).optional(),
  ticketId: z.uuid().optional(),
  productId: z.uuid().optional(),
});

/** Figures of one piece or kg, whichever the product is counted in. */
const figures = {
  quantity: goodsQuantity,
  /** Weight of all of it. Goods counted in kg weigh their quantity instead. */
  weightKg: z.number().positive().max(999_999).multipleOf(0.01).nullish(),
  cost: z.object({
    amount: pieceAmount,
    currency: z.enum(CURRENCIES),
    /** Needed when the currency is not the company's. */
    rate: rateSchema.nullish(),
  }),
  /** A suggestion for whoever sells it. */
  price: z.object({ amount: pieceAmount, currency: z.enum(CURRENCIES) }).nullish(),
};

export const createStockSchema = z.object({
  productId: z.uuid(),
  /** Null for goods that came without a ticket in the system: those are here already. */
  ticketLegId: z.uuid().nullable(),
  ...figures,
});

export const updateStockSchema = z
  .object(figures)
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');

/** Zero when none of it came. */
export const arriveStockSchema = z.object({ quantity: goodsQuantity.or(z.literal(0)) });

/** Null takes it off a ticket it was put on by mistake. */
export const setStockTicketSchema = z.object({ ticketLegId: z.uuid().nullable() });

export const goodsToStockSchema = z.object({ quantity: goodsQuantity });

export const createLossSchema = z.object({
  quantity: goodsQuantity,
  reason: z.enum(LOSS_REASONS),
  note: optionalText(500),
});

export type StockState = (typeof STOCK_STATES)[number];
export type ListStockQuery = z.infer<typeof listStockQuerySchema>;
export type CreateStockDto = z.infer<typeof createStockSchema>;
export type UpdateStockDto = z.infer<typeof updateStockSchema>;
export type ArriveStockDto = z.infer<typeof arriveStockSchema>;
export type SetStockTicketDto = z.infer<typeof setStockTicketSchema>;
export type GoodsToStockDto = z.infer<typeof goodsToStockSchema>;
export type CreateLossDto = z.infer<typeof createLossSchema>;
