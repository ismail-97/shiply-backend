import { z } from 'zod';

/** The viewer's calendar date. Flight times have no time zone, so "today" has to come from the client. */
export const dashboardQuerySchema = z.object({
  today: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
    .refine((s) => {
      const d = new Date(`${s}T00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
    }, 'Not a real date')
    .transform((s) => new Date(`${s}T00:00Z`)),
});
export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;
