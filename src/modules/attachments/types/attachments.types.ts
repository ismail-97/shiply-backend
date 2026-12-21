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
  shared: boolean;
  createdBy: string;
  archivedAt: Date | null;
}
