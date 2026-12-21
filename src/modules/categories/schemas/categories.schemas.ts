import { z } from 'zod';
import { archivedFilter, nameField } from '../../../common/master-data/schemas/master.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';

export const listCategoriesQuerySchema = listQuerySchema(['name', 'created'] as const).extend({
  archived: archivedFilter,
});

export const createCategorySchema = z.object({
  name: nameField,
});

export const updateCategorySchema = createCategorySchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export type ListCategoriesQuery = z.infer<typeof listCategoriesQuerySchema>;
export type CreateCategoryDto = z.infer<typeof createCategorySchema>;
export type UpdateCategoryDto = z.infer<typeof updateCategorySchema>;
