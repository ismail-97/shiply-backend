import { z } from 'zod';
import { archivedFilter } from '../../../common/master-data/schemas/master.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';
import { airport, city, country, flightNumber } from '../../flights/schemas/flights.schemas.js';

const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:mm');

const fields = {
  airlineId: z.uuid(),
  flightNumber,
  originCountry: country,
  originCity: city,
  originAirport: airport,
  destinationCountry: country,
  destinationCity: city,
  destinationAirport: airport,
  departsTime: timeOfDay,
  arrivesTime: timeOfDay,
  arrivalDayOffset: z.number().int().min(0).max(2),
};

export const listFlightTemplatesQuerySchema = listQuerySchema([
  'number',
  'created',
] as const).extend({ archived: archivedFilter });

export const createFlightTemplateSchema = z.object({
  ...fields,
  arrivalDayOffset: fields.arrivalDayOffset.default(0),
});

export const updateFlightTemplateSchema = z
  .object(fields)
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');

export type ListFlightTemplatesQuery = z.infer<typeof listFlightTemplatesQuerySchema>;
export type CreateFlightTemplateDto = z.infer<typeof createFlightTemplateSchema>;
export type UpdateFlightTemplateDto = z.infer<typeof updateFlightTemplateSchema>;
