import { z } from 'zod';
import {
  archivedFilter,
  optionalText,
} from '../../../common/master-data/schemas/master.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';
import { localTime } from '../../../common/travel/local-time.js';

export const country = z
  .string()
  .trim()
  .length(2)
  .transform((v) => v.toUpperCase());
export const city = z.string().trim().min(1).max(100);
export const airport = z
  .string()
  .trim()
  .nullish()
  .transform((v) => v?.toUpperCase() || null)
  .refine((v) => v === null || /^[A-Z]{3}$/.test(v), 'Airport code is three letters');
export const flightNumber = z
  .string()
  .transform((v) => v.replace(/[\s-]/g, '').toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9]{1,8}$/, 'Letters and digits, up to 8'));

const fields = {
  airlineId: z.uuid(),
  flightNumber,
  originCountry: country,
  originCity: city,
  originAirport: airport,
  destinationCountry: country,
  destinationCity: city,
  destinationAirport: airport,
  departsAt: localTime,
  arrivesAt: localTime,
  notes: optionalText(2000),
};

export const listFlightsQuerySchema = listQuerySchema([
  'departs',
  'number',
  'created',
] as const).extend({
  archived: archivedFilter,
  when: z.enum(['upcoming', 'past', 'all']).default('all'),
  airlineId: z.uuid().optional(),
});

export const createFlightSchema = z.object(fields);

export const updateFlightSchema = z
  .object(fields)
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');

export type ListFlightsQuery = z.infer<typeof listFlightsQuerySchema>;
export type CreateFlightDto = z.infer<typeof createFlightSchema>;
export type UpdateFlightDto = z.infer<typeof updateFlightSchema>;
