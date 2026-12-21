import type { INestApplication } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { ServerOptions } from 'socket.io';

/** Lets the frontend's origin open sockets, and keeps client messages small. */
export class SocketAdapter extends IoAdapter {
  constructor(
    app: INestApplication,
    private readonly origin: string,
  ) {
    super(app);
  }

  override createIOServer(port: number, options?: ServerOptions) {
    return super.createIOServer(port, {
      ...(options as ServerOptions),
      cors: { origin: this.origin },
      maxHttpBufferSize: 4096,
    });
  }
}
