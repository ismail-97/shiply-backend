import { z } from 'zod';
import { CURRENCIES } from '../../../common/currencies.js';
import {
  archivedFilter,
  optionalText,
} from '../../../common/master-data/schemas/master.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';
import { rateSchema } from '../../payments/schemas/payments.schemas.js';

const weight = z.number().min(0).max(999).multipleOf(0.01);

const baggageSchema = z
  .object({
    baggageTypeId: z.uuid(),
    piecesTotal: z.number().int().min(1).max(20),
    piecesMine: z.number().int().min(0).max(20),
    maxWeightKg: weight.positive(),
    emptyWeightKg: weight,
  })
  .refine((b) => b.piecesMine <= b.piecesTotal, {
    path: ['piecesMine'],
    message: 'Cannot exceed the total pieces',
  })
  .refine((b) => b.emptyWeightKg < b.maxWeightKg, {
    path: ['emptyWeightKg'],
    message: 'Must be less than the maximum weight',
  });

const unique = <T>(items: T[], key: (item: T) => string) =>
  new Set(items.map(key)).size === items.length;

const legSchema = z.object({
  /** Present when editing an existing leg: keeps its identity even if the flight changes. */
  id: z.uuid().optional(),
  flightId: z.uuid(),
  baggage: z
    .array(baggageSchema)
    .max(10)
    .refine((b) => unique(b, (x) => x.baggageTypeId), 'A bag type appears twice')
    .default([]),
});

/** One leg is one-way, two are a round trip. */
const legs = z
  .array(legSchema)
  .min(1)
  .max(2)
  .refine((l) => unique(l, (x) => x.flightId), 'Both legs use the same flight');

const fields = {
  travelerId: z.uuid(),
  bookingRef: optionalText(40),
  notes: optionalText(2000),
  legs,
};

/** Money: minor units plus currency. Owner and admin only; checked in the service. */
const money = {
  costAmount: z.number().int().min(0).max(1_000_000_000_000).nullable(),
  costCurrency: z.enum(CURRENCIES).nullable(),
  /** What we pay of the cost, in the same currency. */
  paidShareAmount: z.number().int().min(0).max(1_000_000_000_000).nullable(),
  /** Confirmed by the person when the cost is not in the company's currency. */
  costRate: rateSchema.nullable(),
};

export const listTicketsQuerySchema = listQuerySchema(['created'] as const).extend({
  archived: archivedFilter,
  travelerId: z.uuid().optional(),
  flightId: z.uuid().optional(),
});

export const createTicketSchema = z.object(fields).extend(z.object(money).partial().shape);

export const updateTicketSchema = z
  .object({ ...fields, ...money })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');

export type ListTicketsQuery = z.infer<typeof listTicketsQuerySchema>;
export type CreateTicketDto = z.infer<typeof createTicketSchema>;
export type UpdateTicketDto = z.infer<typeof updateTicketSchema>;
export type LegInput = z.infer<typeof legSchema>;
