import type { AttachmentTarget } from '../../../database/models/index.js';

export interface PortalFileView {
  id: string;
  fileName: string;
  contentType: string;
  size: number;
  createdAt: Date;
  /** Short-lived link for showing an image in place; null for other files. */
  previewUrl: string | null;
}

/** A picture of one of the shipments on a ticket leg; `targetId` is the shipment. */
export interface LegPictureView extends AttachmentView {
  customerName: string;
}

export interface AttachmentView extends PortalFileView {
  targetType: AttachmentTarget;
  targetId: string;
  shared: boolean;
  pieces: number | null;
  createdBy: string;
  /** The sender in the chat it was imported from, with the time it was sent. */
  sentBy: string | null;
  sentAt: Date | null;
}
