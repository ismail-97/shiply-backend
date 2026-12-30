import { z } from 'zod';
import { listQuerySchema } from '../../../common/pagination/schemas/list-query.schema.js';
import { ATTACHMENT_TARGETS } from '../../../database/models/index.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Only types a browser displays without running anything in them. */
export const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;

const target = {
  targetType: z.enum(ATTACHMENT_TARGETS),
  targetId: z.uuid(),
  /** Narrows a ticket to one of its flights. A new file without it goes to the first one. */
  ticketLegId: z.uuid().optional(),
};
const legOfTicket = (v: { targetType: string; ticketLegId?: string }) =>
  v.targetType === 'ticket' || v.ticketLegId === undefined;

export const MAX_FILES = 50;

export const createAttachmentSchema = z
  .object({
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
  })
  .refine(legOfTicket);
export type CreateAttachmentDto = z.infer<typeof createAttachmentSchema>;

export const listAttachmentsQuerySchema = listQuerySchema(['created'])
  .extend(target)
  .refine(legOfTicket);
export type ListAttachmentsQuery = z.infer<typeof listAttachmentsQuerySchema>;

/** Files of one ticket, to another of its flights. */
export const moveAttachmentsSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(MAX_FILES),
  ticketLegId: z.uuid(),
});
export type MoveAttachmentsDto = z.infer<typeof moveAttachmentsSchema>;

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

/** The browser turns or crops the picture itself and announces the edited copy, as for a new file. */
export const startReplacementSchema = z.object({
  contentType: z.enum(IMAGE_TYPES),
  size: z.number().int().min(1).max(MAX_FILE_BYTES),
});
export type StartReplacementDto = z.infer<typeof startReplacementSchema>;

export const finishReplacementSchema = z.object({
  uploadId: z.uuid(),
  contentType: z.enum(IMAGE_TYPES),
});
export type FinishReplacementDto = z.infer<typeof finishReplacementSchema>;

export const portalFilesQuerySchema = listQuerySchema(['created']);
export type PortalFilesQuery = z.infer<typeof portalFilesQuerySchema>;
