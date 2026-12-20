import { StandardSchemaValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Express } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { SocketAdapter } from './realtime/socket-adapter.js';
import type { Env } from './config/env.js';

/** Shared by main.ts and the e2e tests so both run the same HTTP pipeline. */
export function configureApp(app: INestApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  if (config.get('TRUST_PROXY', { infer: true })) {
    (app.getHttpAdapter().getInstance() as Express).set('trust proxy', 1); // one proxy hop: req.ip = real client
  }
  app.use(helmet());
  app.use(cookieParser());
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.useWebSocketAdapter(new SocketAdapter(app, config.get('FRONTEND_URL', { infer: true })));
  app.enableShutdownHooks();
}
