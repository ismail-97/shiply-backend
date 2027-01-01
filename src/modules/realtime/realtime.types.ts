import type { ChatTarget } from '../../database/models/index.js';

/** One chat: a shipment's or a ticket's. */
export interface ChatRef {
  targetType: ChatTarget;
  targetId: string;
}

/** What one instance tells the others. Delivered to every instance, including the sender. */
export type RealtimeMessage =
  | {
      kind: 'event';
      tenantId: string;
      chat?: ChatRef;
      /** Only these people, plus those who see every shipment. */
      assigneeIds?: string[];
      name: string;
      data: unknown;
    }
  /** Puts everyone who can no longer open these shipments out of their chats. */
  | { kind: 'restrict'; tenantId: string; chats: ChatRef[]; assigneeIds: string[] }
  | { kind: 'revoke'; sessionId?: string; userId?: string; tenantId?: string };
