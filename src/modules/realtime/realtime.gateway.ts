import { Logger, OnApplicationShutdown } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import {
  OnGatewayConnection,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Subscription } from 'rxjs';
import { Op } from 'sequelize';
import type { Server, Socket } from 'socket.io';
import { z } from 'zod';
import type { Principal } from '../auth/auth.types.js';
import { JwtAuthProvider } from '../auth/jwt-auth.provider.js';
import { roleAllows } from '../../common/permissions/utils/role-allows.js';
import { visibleShipments } from '../../common/permissions/utils/visible-shipments.js';
import { CHAT_TARGETS, Shipment } from '../../database/models/index.js';
import { TenantDb } from '../../database/tenant-db.service.js';
import { RealtimeBus } from './realtime-bus.service.js';
import type { ChatRef, RealtimeMessage } from './realtime.types.js';

interface SocketData {
  principal: Principal;
  expiresAt: number;
}

const roomOf = {
  tenant: (tenantId: string) => `tenant:${tenantId}`,
  user: (tenantId: string, userId: string) => `user:${tenantId}:${userId}`,
  /** Those who see every shipment, assigned or not. */
  overseers: (tenantId: string) => `overseers:${tenantId}`,
  // Named under the company, so joining one can never reach another company's chat.
  chat: (tenantId: string, { targetType, targetId }: ChatRef) =>
    `chat:${tenantId}:${targetType}:${targetId}`,
  session: (sessionId: string) => `session:${sessionId}`,
};

const chatRef = z.object({ targetType: z.enum(CHAT_TARGETS), targetId: z.uuid() });

/**
 * Live updates for staff. Clients only say which chat they are looking at and that they are
 * typing: every write goes through REST. A socket lives no longer than its access token, and drops
 * as soon as its session is revoked.
 */
@WebSocketGateway()
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnApplicationShutdown {
  private readonly logger = new Logger(RealtimeGateway.name);
  @WebSocketServer() private server: Server;
  private subscription?: Subscription;

  constructor(
    private readonly auth: JwtAuthProvider,
    private readonly bus: RealtimeBus,
    private readonly db: TenantDb,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
  ) {}

  afterInit(server: Server): void {
    server.use((socket, next) => {
      this.admit(socket).then(
        (ok) => next(ok ? undefined : new Error('UNAUTHORIZED')),
        () => next(new Error('UNAVAILABLE')),
      );
    });
    this.subscription = this.bus.messages.subscribe((message) => this.deliver(message));
  }

  handleConnection(socket: Socket): void {
    const { principal, expiresAt } = socket.data as SocketData;
    const { tenantId, userId, sessionId, fullName } = principal;
    const seesAll = roleAllows(principal.role, 'viewAllShipments');
    void socket.join([
      roomOf.tenant(tenantId),
      roomOf.session(sessionId),
      roomOf.user(tenantId, userId),
      ...(seesAll ? [roomOf.overseers(tenantId)] : []),
    ]);

    const expiry = setTimeout(() => socket.disconnect(true), expiresAt - Date.now());
    socket.on('disconnect', () => clearTimeout(expiry));

    const on = (event: string, handle: (chat: ChatRef) => void) =>
      socket.on(event, (body: unknown) => {
        const parsed = chatRef.safeParse(body);
        if (parsed.success) handle(parsed.data);
      });
    // Chats on screen: one may be closed again before its check comes back.
    const wanted = new Set<string>();
    on('chat:join', (chat) => {
      const room = roomOf.chat(tenantId, chat);
      wanted.add(room);
      this.mayJoin(principal, chat).then(
        (ok) => ok && wanted.has(room) && void socket.join(room),
        (err: Error) => this.logger.warn(`chat join check failed: ${err.message}`),
      );
    });
    on('chat:leave', (chat) => {
      const room = roomOf.chat(tenantId, chat);
      wanted.delete(room);
      void socket.leave(room);
    });
    on('chat:typing', (chat) => {
      if (!socket.rooms.has(roomOf.chat(tenantId, chat))) return;
      void this.bus.emit(tenantId, 'typing', { ...chat, userId, name: fullName }, chat);
    });
  }

  onApplicationShutdown(): void {
    this.subscription?.unsubscribe();
  }

  private async admit(socket: Socket): Promise<boolean> {
    const token: unknown = socket.handshake.auth.token;
    if (typeof token !== 'string') return false;
    const found = await this.auth.identify(token);
    if (!found || !roleAllows(found.principal.role, 'operate')) return false;
    socket.data = found satisfies SocketData;
    return true;
  }

  /** Only a shipment's chat is limited, and only for those who do not see every shipment. */
  private async mayJoin(principal: Principal, chat: ChatRef): Promise<boolean> {
    if (chat.targetType !== 'shipment' || roleAllows(principal.role, 'viewAllShipments'))
      return true;
    const { tenantId, userId } = principal;
    const found = await this.db.run({ tenantId, userId }, (tx) =>
      this.shipments.count({
        where: { [Op.and]: [{ id: chat.targetId, tenantId }, visibleShipments(principal)] },
        transaction: tx,
      }),
    );
    return found > 0;
  }

  private deliver(message: RealtimeMessage): void {
    if (message.kind === 'event') {
      const { tenantId, chat, assigneeIds, name, data } = message;
      const rooms = assigneeIds
        ? [roomOf.overseers(tenantId), ...assigneeIds.map((id) => roomOf.user(tenantId, id))]
        : chat
          ? roomOf.chat(tenantId, chat)
          : roomOf.tenant(tenantId);
      this.server.local.to(rooms).emit(name, data);
      return;
    }
    if (message.kind === 'restrict') {
      const { tenantId, chats, assigneeIds } = message;
      const allowed = [
        roomOf.overseers(tenantId),
        ...assigneeIds.map((id) => roomOf.user(tenantId, id)),
      ];
      for (const chat of chats) {
        const room = roomOf.chat(tenantId, chat);
        this.server.local.in(room).except(allowed).socketsLeave(room);
      }
      return;
    }
    const { sessionId, userId, tenantId } = message;
    if (sessionId) this.server.local.in(roomOf.session(sessionId)).disconnectSockets(true);
    if (!userId) return;
    for (const socket of this.server.of('/').sockets.values()) {
      const { principal } = socket.data as SocketData;
      if (principal.userId === userId && (!tenantId || principal.tenantId === tenantId))
        socket.disconnect(true);
    }
  }
}
