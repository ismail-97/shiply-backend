import { z } from 'zod';
import { listQuerySchema } from '../../../common/pagination/schemas/list-query.schema.js';
import { ATTACHMENT_TARGETS } from '../../../database/models/index.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Only types a browser displays without running anything in them. */
export const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;

const target = {
  targetType: z.enum(ATTACHMENT_TARGETS),
  targetId: z.uuid(),
};

export const createAttachmentSchema = z.object({
  ...target,
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(200)
    // Control characters would end up in the download header.
    .refine((v) => !/\p{Cc}/u.test(v)),
  contentType: z.enum(FILE_TYPES),
  size: z.number().int().min(1).max(MAX_FILE_BYTES),
  /** Who sent the file in the chat it comes from, and when. Only an import says so. */
  sentBy: z.string().trim().min(1).max(120).optional(),
  sentAt: z.iso.datetime({ offset: true }).optional(),
});
export type CreateAttachmentDto = z.infer<typeof createAttachmentSchema>;

export const listAttachmentsQuerySchema = listQuerySchema(['created']).extend(target);
export type ListAttachmentsQuery = z.infer<typeof listAttachmentsQuerySchema>;

export const legPicturesQuerySchema = listQuerySchema(['created']).extend({
  ticketLegId: z.uuid(),
});
export type LegPicturesQuery = z.infer<typeof legPicturesQuerySchema>;

export const MAX_PIECES = 9999;

export const updateAttachmentSchema = z
  .object({
    shared: z.boolean().optional(),
    /** null clears the count. */
    pieces: z.number().int().min(1).max(MAX_PIECES).nullable().optional(),
  })
  .refine((v) => v.shared !== undefined || v.pieces !== undefined);
export type UpdateAttachmentDto = z.infer<typeof updateAttachmentSchema>;

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

/** The browser turns the picture itself and announces the turned copy, as for a new file. */
export const startRotationSchema = z.object({
  contentType: z.enum(IMAGE_TYPES),
  size: z.number().int().min(1).max(MAX_FILE_BYTES),
});
export type StartRotationDto = z.infer<typeof startRotationSchema>;

export const finishRotationSchema = z.object({
  uploadId: z.uuid(),
  contentType: z.enum(IMAGE_TYPES),
});
export type FinishRotationDto = z.infer<typeof finishRotationSchema>;

export const portalFilesQuerySchema = listQuerySchema(['created']);
export type PortalFilesQuery = z.infer<typeof portalFilesQuerySchema>;
