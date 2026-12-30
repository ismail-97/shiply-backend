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

export interface AttachmentView extends PortalFileView {
  targetType: AttachmentTarget;
  targetId: string;
  /** Set for files of a ticket. */
  ticketLegId: string | null;
  shared: boolean;
  pieces: number | null;
  createdBy: string;
  /** The sender in the chat it was imported from, with the time it was sent. */
  sentBy: string | null;
  sentAt: Date | null;
}

export interface ShipmentPicturesView {
  shipmentId: string;
  customerName: string;
  flightNumber: string;
  /** Airport wall-clock time. */
  departsAt: string;
  pictures: AttachmentView[];
}
