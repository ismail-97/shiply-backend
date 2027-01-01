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

/** The message a reply answers, in brief. */
export interface ReplyView {
  id: string;
  author: string;
  /** The start of its text. */
  body: string;
  /** How many files it carries, for a message with no text. */
  files: number;
  /** A link to show its first picture in place, when it carries one. */
  thumbnail: string | null;
}

export interface MessageView extends ChatRef {
  id: string;
  body: string;
  files: ChatFileView[];
  /** Brought in from another app: the name is the original sender's. */
  imported: boolean;
  /** The imported sender was matched to the author's account. */
  mapped: boolean;
  author: { id: string; name: string };
  replyTo: ReplyView | null;
  createdAt: Date;
}

export interface ReadView {
  userId: string;
  name: string;
  lastReadAt: Date;
}

/** Newest first, with how far everyone has read. */
export type MessagePage = Paginated<MessageView> & { reads: ReadView[] };
