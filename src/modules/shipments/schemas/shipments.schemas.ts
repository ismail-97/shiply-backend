import { z } from 'zod';
import {
  archivedFilter,
  optionalText,
} from '../../../common/master-data/schemas/master.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';
import { PAYMENT_STATUSES, SHIPMENT_STATUSES } from '../../../database/models/index.js';

const itemSchema = z.object({
  categoryId: z.uuid(),
  description: optionalText(300),
  quantity: z.number().int().min(1).max(100_000),
  /** Weight of the whole line. */
  weightKg: z.number().positive().max(999_999).multipleOf(0.01),
});

const items = z.array(itemSchema).max(50);

const fields = {
  customerId: z.uuid(),
  ticketLegId: z.uuid(),
  /** One of the customer's addresses and phones; copied onto the shipment. Null clears it. */
  addressId: z.uuid().nullable().optional(),
  phoneId: z.uuid().nullable().optional(),
  notes: optionalText(2000),
};

export const listShipmentsQuerySchema = listQuerySchema(['created', 'number'] as const).extend({
  archived: archivedFilter,
  status: z.enum(SHIPMENT_STATUSES).optional(),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
  customerId: z.uuid().optional(),
  flightId: z.uuid().optional(),
  ticketLegId: z.uuid().optional(),
});

export const legOptionsQuerySchema = listQuerySchema(['departs'] as const).extend({
  when: z.enum(['upcoming', 'all']).default('upcoming'),
});

export const createShipmentSchema = z.object({ ...fields, items: items.default([]) });

export const updateShipmentSchema = z
  .object({ ...fields, items })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');

export const changeStatusSchema = z.object({ status: z.enum(SHIPMENT_STATUSES) });

export type ListShipmentsQuery = z.infer<typeof listShipmentsQuerySchema>;
export type LegOptionsQuery = z.infer<typeof legOptionsQuerySchema>;
export type CreateShipmentDto = z.infer<typeof createShipmentSchema>;
export type UpdateShipmentDto = z.infer<typeof updateShipmentSchema>;
export type ChangeStatusDto = z.infer<typeof changeStatusSchema>;
export type ItemInput = z.infer<typeof itemSchema>;
