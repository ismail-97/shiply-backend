import { z } from 'zod';
import {
  archivedFilter,
  nameField,
  optionalText,
  phoneSchema,
} from '../../../common/master-data/schemas/master.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';

export const listTravelersQuerySchema = listQuerySchema(['name', 'created'] as const).extend({
  archived: archivedFilter,
});

export const createTravelerSchema = z.object({
  name: nameField,
  idNote: optionalText(200),
  notes: optionalText(2000),
  phones: z.array(phoneSchema).max(10).default([]),
});

/** Sending `phones` replaces the whole list; leaving it out keeps it as it is. */
export const updateTravelerSchema = z
  .object({
    name: nameField,
    idNote: optionalText(200),
    notes: optionalText(2000),
    phones: z.array(phoneSchema).max(10),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export type ListTravelersQuery = z.infer<typeof listTravelersQuerySchema>;
export type CreateTravelerDto = z.infer<typeof createTravelerSchema>;
export type UpdateTravelerDto = z.infer<typeof updateTravelerSchema>;
