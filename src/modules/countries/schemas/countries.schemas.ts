import type { z } from 'zod';
import { listQuerySchema } from '../../../common/pagination/index.js';

export const listCountriesQuerySchema = listQuerySchema(['name', 'code'] as const);
export type ListCountriesQuery = z.infer<typeof listCountriesQuerySchema>;
