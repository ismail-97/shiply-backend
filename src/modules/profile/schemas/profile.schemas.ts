import { z } from 'zod';

/** The browser scales the picture down first, so a real one is far smaller. */
export const MAX_AVATAR_BYTES = 1024 * 1024;

export const startAvatarSchema = z.object({
  contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  size: z.number().int().min(1).max(MAX_AVATAR_BYTES),
});
export type StartAvatarDto = z.infer<typeof startAvatarSchema>;

export const finishAvatarSchema = z.object({ uploadId: z.uuid() });
export type FinishAvatarDto = z.infer<typeof finishAvatarSchema>;
