import { StandardSchemaValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Express } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { SocketAdapter } from './modules/realtime/socket-adapter.js';
import type { Env } from './config/env.js';

/** Shared by main.ts and the e2e tests so both run the same HTTP pipeline. */
export function configureApp(app: INestApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const proxies = config.get('TRUST_PROXY', { infer: true });
  // Trusting too few hops makes every user share a proxy's address; too many lets a client spoof theirs.
  if (proxies > 0) (app.getHttpAdapter().getInstance() as Express).set('trust proxy', proxies);
  app.use(helmet());
  app.use(cookieParser());
  // The default of 100 kB is too small for an imported chat.
  (app as NestExpressApplication).useBodyParser('json', { limit: '1mb' });
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.useWebSocketAdapter(new SocketAdapter(app, config.get('FRONTEND_URL', { infer: true })));
  app.enableShutdownHooks();
}
