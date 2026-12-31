import { z } from 'zod';
import { CURRENCIES } from '../../../common/currencies.js';
import { optionalText } from '../../../common/master-data/schemas/master.schemas.js';
import { goodsQuantity, pieceAmount } from '../../../common/money/money.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';
import { LOSS_REASONS, ORDER_STATUSES } from '../../../database/models/index.js';

export const listOrdersQuerySchema = listQuerySchema(['created', 'customer'] as const).extend({
  status: z.enum(ORDER_STATUSES).optional(),
  customerId: z.uuid().optional(),
});

/** Also the body of an edit, which replaces all of it. */
export const saveOrderSchema = z.object({
  customerId: z.uuid(),
  currency: z.enum(CURRENCIES),
  note: optionalText(500),
  /** Each takes from one lot; goods from two tickets are two lines. */
  lines: z
    .array(
      z.object({
        stockLotId: z.uuid(),
        quantity: goodsQuantity,
        /** One piece or kg. */
        price: pieceAmount.min(1),
      }),
    )
    .min(1)
    .max(100),
});

/** Giving back everything that is left cancels the order. */
export const createReturnSchema = z.object({
  lines: z
    .array(z.object({ lineId: z.uuid(), quantity: goodsQuantity }))
    .min(1)
    .max(100)
    .refine((v) => new Set(v.map((l) => l.lineId)).size === v.length, 'A line is there twice'),
  /** Back to the stock, or why it cannot be sold again. */
  outcome: z.enum(['stock', ...LOSS_REASONS]),
  note: optionalText(500),
});

export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;
export type SaveOrderDto = z.infer<typeof saveOrderSchema>;
export type CreateReturnDto = z.infer<typeof createReturnSchema>;
