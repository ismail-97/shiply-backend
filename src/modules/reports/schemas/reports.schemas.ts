import { z } from 'zod';
import { listQuerySchema } from '../../../common/pagination/index.js';

export const tripReportQuerySchema = listQuerySchema(['departs'] as const).extend({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
});
export type TripReportQuery = z.infer<typeof tripReportQuerySchema>;

export const monthReportQuerySchema = listQuerySchema(['month'] as const);
export type MonthReportQuery = z.infer<typeof monthReportQuerySchema>;
