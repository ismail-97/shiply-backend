import { z } from 'zod';

/** `inline=true` asks for a link that shows the file; without it the link saves the file. */
export const fileUrlQuerySchema = z.object({
  inline: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});
export type FileUrlQuery = z.infer<typeof fileUrlQuerySchema>;
