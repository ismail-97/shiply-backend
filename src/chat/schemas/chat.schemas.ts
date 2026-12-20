import { z } from 'zod';
import { CHAT_TARGETS } from '../../database/models/index.js';
import { listQuerySchema } from '../../common/pagination/schemas/list-query.schema.js';

export const listMessagesQuerySchema = listQuerySchema(['created']);
export type ListMessagesQuery = z.infer<typeof listMessagesQuerySchema>;

export const createMessageSchema = z.object({ body: z.string().trim().min(1).max(4000) });
export type CreateMessageDto = z.infer<typeof createMessageSchema>;

export const unreadQuerySchema = z.object({
  targetType: z.enum(CHAT_TARGETS),
  ids: z
    .string()
    .transform((v) => v.split(','))
    .pipe(z.array(z.uuid()).min(1).max(100)),
});
export type UnreadQuery = z.infer<typeof unreadQuerySchema>;
