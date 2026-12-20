import type { Paginated } from '../../common/pagination/index.js';
import type { ChatRef } from '../../realtime/realtime.types.js';

export type MessageView = ChatRef & {
  id: string;
  body: string;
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
