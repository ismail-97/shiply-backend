import { z } from 'zod';
import { CHAT_TARGETS } from '../../../database/models/index.js';
import { listQuerySchema } from '../../../common/pagination/schemas/list-query.schema.js';

export const listMessagesQuerySchema = listQuerySchema(['created']);
export type ListMessagesQuery = z.infer<typeof listMessagesQuerySchema>;

export const MAX_CHAT_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_FILES_PER_MESSAGE = 10;

/** Nothing a browser would run: no HTML, SVG or scripts. */
export const CHAT_FILE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'audio/mpeg',
  'audio/mp4',
  'audio/ogg',
  'audio/webm',
  'audio/wav',
  'application/pdf',
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
  'text/plain',
  'text/csv',
] as const;

export const createChatFileSchema = z.object({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(200)
    // Control characters would end up in the download header.
    .refine((v) => !/\p{Cc}/u.test(v)),
  contentType: z.enum(CHAT_FILE_TYPES),
  size: z.number().int().min(1).max(MAX_CHAT_FILE_BYTES),
});
export type CreateChatFileDto = z.infer<typeof createChatFileSchema>;

export const createMessageSchema = z
  .object({
    body: z.string().trim().max(4000).default(''),
    fileIds: z.array(z.uuid()).max(MAX_FILES_PER_MESSAGE).default([]),
    replyToId: z.uuid().optional(),
  })
  .refine((m) => m.body || m.fileIds.length, { path: ['body'] });
export type CreateMessageDto = z.infer<typeof createMessageSchema>;

export const importMessagesSchema = z.object({
  messages: z
    .array(
      z.object({
        author: z.string().trim().min(1).max(120),
        /** The team member the sender is, when the person importing said so. */
        userId: z.uuid().optional(),
        /** Empty for a message that is only a file. */
        body: z.string().trim().max(4000).default(''),
        /** Files already uploaded to this chat, as in a message sent from the app. */
        fileIds: z.array(z.uuid()).max(MAX_FILES_PER_MESSAGE).default([]),
        sentAt: z.iso.datetime({ offset: true }),
        /** Position in this list of the message this one answers: always an earlier one. */
        replyTo: z.number().int().min(0).optional(),
      }),
    )
    .min(1)
    .max(2000)
    .refine((all) => all.every((m, index) => m.replyTo === undefined || m.replyTo < index), {
      message: 'IMPORT_INVALID_REPLY',
    })
    .refine((all) => all.every((m) => m.body || m.fileIds.length), {
      message: 'A message needs text or a file',
    })
    .refine((all) => {
      const ids = all.flatMap((m) => m.fileIds);
      return new Set(ids).size === ids.length;
    }),
});
export type ImportMessagesDto = z.infer<typeof importMessagesSchema>;

/** Links an imported message to the earlier one it answers, or clears the link. */
export const setReplySchema = z.object({ replyToId: z.uuid().nullable() });
export type SetReplyDto = z.infer<typeof setReplySchema>;

export const unreadQuerySchema = z.object({
  targetType: z.enum(CHAT_TARGETS),
  ids: z
    .string()
    .transform((v) => v.split(','))
    .pipe(z.array(z.uuid()).min(1).max(100)),
});
export type UnreadQuery = z.infer<typeof unreadQuerySchema>;
