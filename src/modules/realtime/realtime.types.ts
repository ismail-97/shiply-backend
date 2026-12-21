import type { ChatTarget } from '../../database/models/index.js';

/** One chat: a shipment's or a ticket's. */
export interface ChatRef {
  targetType: ChatTarget;
  targetId: string;
}

/** What one instance tells the others. Delivered to every instance, including the sender. */
export type RealtimeMessage =
  | { kind: 'event'; tenantId: string; chat?: ChatRef; name: string; data: unknown }
  | { kind: 'revoke'; sessionId?: string; userId?: string; tenantId?: string };
