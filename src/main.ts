import type { Server } from 'node:http';
import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import type { Env } from './config/env.js';

async function bootstrap() {
  // One JSON object per line in production, so logs can be searched and filtered.
  const logger = new ConsoleLogger({ json: process.env.NODE_ENV === 'production' });
  const app = await NestFactory.create(AppModule, { logger });
  configureApp(app);
  // Longer than the reverse proxy keeps idle connections, or it may reuse one Node just closed.
  const server = app.getHttpServer() as Server;
  server.keepAliveTimeout = 125_000;
  server.headersTimeout = 126_000;
  await app.listen(app.get<ConfigService<Env, true>>(ConfigService).get('PORT', { infer: true }));
}
await bootstrap();
