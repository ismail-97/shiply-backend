import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import { Redis } from 'ioredis';
import { Sequelize } from 'sequelize-typescript';

/** Same server and credentials as .env, but pointed at the throwaway test database. */
export function testUrl(envKey: 'DATABASE_URL' | 'DATABASE_MIGRATION_URL'): string {
  const base = process.env[envKey];
  const testDb = process.env.POSTGRES_TEST_DB;
  if (!base || !testDb) throw new Error(`${envKey} and POSTGRES_TEST_DB must be set in .env`);
  const url = new URL(base);
  url.pathname = `/${testDb}`;
  return url.toString();
}

/** Same Redis server as .env, but logical database 1, so tests never touch dev cache entries. */
export function testRedisUrl(): string {
  const base = process.env.REDIS_URL;
  if (!base) throw new Error('REDIS_URL must be set in .env');
  const url = new URL(base);
  url.pathname = '/1';
  return url.toString();
}

async function flushTestRedis(): Promise<void> {
  if (!process.env.REDIS_URL) return; // a test running without Redis
  const redis = new Redis(testRedisUrl());
  await redis.flushdb();
  redis.disconnect();
}

/** Drops everything and applies the real migration files. Returns an owner connection (bypasses RLS). */
export async function resetDatabase(): Promise<Sequelize> {
  const owner = new Sequelize(testUrl('DATABASE_MIGRATION_URL'), {
    dialect: 'postgres',
    logging: false,
  });
  await owner.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await flushTestRedis();
  const dir = path.resolve(import.meta.dirname, '../src/database/migrations');
  for (const file of (await readdir(dir)).filter((f) => /\.(sql|js)$/.test(f)).sort()) {
    const full = path.join(dir, file);
    if (file.endsWith('.sql')) await owner.query(await readFile(full, 'utf8'));
    else
      await (
        await import(pathToFileURL(full).href)
      ).up({ queryInterface: owner.getQueryInterface(), sequelize: owner });
  }
  return owner;
}

/** Must run BEFORE the app module is imported: config is read once, at import time. */
export function useTestEnv(overrides: Record<string, string> = {}): void {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: testUrl('DATABASE_URL'),
    REDIS_URL: testRedisUrl(),
    BCRYPT_COST: '4', // fast hashing in tests
    RATE_LIMIT_ENABLED: 'false',
    CLEANUP_ENABLED: 'false',
    LOOPS_API_KEY: '',
    ...overrides,
  });
}

export interface SentMail {
  kind: 'verify' | 'reset' | 'changed' | 'invite';
  to: string;
  url?: string;
  locale: string;
}

/** Stand-in for MailService that records what would have been sent. */
export class FakeMail {
  sent: SentMail[] = [];
  async sendVerifyEmail(r: { to: string; verifyUrl: string; locale: string }) {
    this.sent.push({ kind: 'verify', to: r.to, url: r.verifyUrl, locale: r.locale });
  }
  async sendResetPassword(r: { to: string; resetUrl: string; locale: string }) {
    this.sent.push({ kind: 'reset', to: r.to, url: r.resetUrl, locale: r.locale });
  }
  async sendPasswordChanged(r: { to: string; locale: string }) {
    this.sent.push({ kind: 'changed', to: r.to, locale: r.locale });
  }
  async sendInvitation(r: { to: string; acceptUrl: string; locale: string }) {
    this.sent.push({ kind: 'invite', to: r.to, url: r.acceptUrl, locale: r.locale });
  }
  last(kind: SentMail['kind'], to: string): SentMail | undefined {
    return [...this.sent].reverse().find((m) => m.kind === kind && m.to === to);
  }
}

export function tokenFrom(url: string | undefined): string {
  const token = url ? new URL(url).searchParams.get('token') : null;
  if (!token) throw new Error(`No token in url: ${url}`);
  return token;
}

/** Extracts "name=value" of the refresh cookie from a supertest response. */
export function refreshCookie(res: { headers: Record<string, unknown> }): string | undefined {
  const raw = res.headers['set-cookie'] as string[] | string | undefined;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.find((c) => c.startsWith('rt='))?.split(';')[0];
}

export async function closeAll(
  app: INestApplication | undefined,
  ...dbs: (Sequelize | undefined)[]
) {
  await app?.close();
  for (const db of dbs) await db?.close();
}
