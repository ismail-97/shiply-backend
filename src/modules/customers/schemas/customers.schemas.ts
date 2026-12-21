import { z } from 'zod';
import { email } from '../../auth/auth.schemas.js';
import {
  addressSchema,
  archivedFilter,
  nameField,
  optionalText,
  phoneSchema,
} from '../../../common/master-data/schemas/master.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';

export const listCustomersQuerySchema = listQuerySchema(['name', 'created'] as const).extend({
  archived: archivedFilter,
});

export const createCustomerSchema = z.object({
  name: nameField,
  notes: optionalText(2000),
  phones: z.array(phoneSchema).max(10).default([]),
  addresses: z.array(addressSchema).max(10).default([]),
});

/** Sending `phones` or `addresses` replaces the whole list; leaving them out keeps it as it is. */
export const updateCustomerSchema = z
  .object({
    name: nameField,
    notes: optionalText(2000),
    phones: z.array(phoneSchema).max(10),
    addresses: z.array(addressSchema).max(10),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const portalInviteSchema = z.object({ email });

export type ListCustomersQuery = z.infer<typeof listCustomersQuerySchema>;
export type CreateCustomerDto = z.infer<typeof createCustomerSchema>;
export type UpdateCustomerDto = z.infer<typeof updateCustomerSchema>;
export type PortalInviteDto = z.infer<typeof portalInviteSchema>;
