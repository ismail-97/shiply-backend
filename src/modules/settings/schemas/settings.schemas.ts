import { z } from 'zod';
import { CURRENCIES } from '../../../common/currencies.js';

export const updateSettingsSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    baseCurrency: z.enum(CURRENCIES).optional(),
  })
  .refine((v) => v.name !== undefined || v.baseCurrency !== undefined, 'Nothing to change');

export type UpdateSettingsDto = z.infer<typeof updateSettingsSchema>;
