import { z } from 'zod';
import { archivedFilter, nameField } from '../../../common/master-data/schemas/master.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';

export const listBaggageTypesQuerySchema = listQuerySchema(['name', 'created'] as const).extend({
  archived: archivedFilter,
});

export const createBaggageTypeSchema = z.object({
  name: nameField,
  defaultMaxWeightKg: z
    .number()
    .positive()
    .max(9999)
    .nullish()
    .transform((v) => v ?? null),
  defaultEmptyWeightKg: z
    .number()
    .min(0)
    .max(9999)
    .nullish()
    .transform((v) => v ?? null),
});

export const updateBaggageTypeSchema = createBaggageTypeSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export type ListBaggageTypesQuery = z.infer<typeof listBaggageTypesQuerySchema>;
export type CreateBaggageTypeDto = z.infer<typeof createBaggageTypeSchema>;
export type UpdateBaggageTypeDto = z.infer<typeof updateBaggageTypeSchema>;
