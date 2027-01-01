import { z } from 'zod';

export const createNoteSchema = z.object({ body: z.string().trim().min(1).max(4000) });
export type CreateNoteDto = z.infer<typeof createNoteSchema>;

export const moveMessageSchema = z.object({ messageId: z.uuid() });
export type MoveMessageDto = z.infer<typeof moveMessageSchema>;
