import { z } from 'zod';
import { listQuerySchema } from '../../../common/pagination/index.js';

export const portalShipmentsQuerySchema = listQuerySchema(['created'] as const);

export const portalFlightsQuerySchema = listQuerySchema(['departs'] as const).extend({
  when: z.enum(['upcoming', 'past']).default('upcoming'),
});

export type PortalShipmentsQuery = z.infer<typeof portalShipmentsQuerySchema>;
export type PortalFlightsQuery = z.infer<typeof portalFlightsQuerySchema>;
