import type { MessageView } from './chat.types.js';

/** `author` wrote it, in the notes or in the chat it was moved from. */
export interface NoteView extends MessageView {
  /** Who moved it here from the chat. Null for one written as a note. */
  movedBy: string | null;
  removable: boolean;
}
