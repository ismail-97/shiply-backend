import { z } from 'zod';
import { archivedFilter, nameField } from '../../../common/master-data/schemas/master.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';

export const listAirlinesQuerySchema = listQuerySchema(['name', 'iata', 'created'] as const).extend(
  {
    archived: archivedFilter,
  },
);

export const createAirlineSchema = z.object({
  name: nameField,
  iataCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{2,3}$/)
    .nullish()
    .transform((v) => v || null),
});

export const updateAirlineSchema = createAirlineSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export type ListAirlinesQuery = z.infer<typeof listAirlinesQuerySchema>;
export type CreateAirlineDto = z.infer<typeof createAirlineSchema>;
export type UpdateAirlineDto = z.infer<typeof updateAirlineSchema>;
