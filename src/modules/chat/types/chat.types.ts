import type { Paginated } from '../../../common/pagination/index.js';
import type { ChatRef } from '../../realtime/realtime.types.js';

export interface ChatFileView {
  id: string;
  fileName: string;
  contentType: string;
  size: number;
  /** For showing an image, video or sound in place; null for other files. */
  previewUrl: string | null;
}

export type MessageView = ChatRef & {
  id: string;
  body: string;
  files: ChatFileView[];
  /** Brought in from another app: the name is the original sender's. */
  imported: boolean;
  /** The imported sender was matched to the author's account. */
  mapped: boolean;
  author: { id: string; name: string };
  createdAt: Date;
};

export interface ReadView {
  userId: string;
  name: string;
  lastReadAt: Date;
}

/** Newest first, with how far everyone has read. */
export type MessagePage = Paginated<MessageView> & { reads: ReadView[] };
