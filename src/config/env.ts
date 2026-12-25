import { z } from 'zod';

const boolString = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(fallback)
    .transform((v) => v === 'true');

export const envSchema = z
  .object({
    // No default: a deployment that forgets it would silently get insecure cookies and logged secrets.
    NODE_ENV: z.enum(['development', 'test', 'production'], {
      error: 'NODE_ENV must be set to development, test or production',
    }),
    PORT: z.coerce.number().int().positive().default(3000),
    /**
     * How many reverse proxies sit in front of the app, so req.ip is the client and not a proxy.
     * 0 = none; Vercel then Railway = 2. 'true' and 'false' still work (1 and 0).
     */
    TRUST_PROXY: z
      .string()
      .default('0')
      .transform((v) => (v === 'true' ? 1 : v === 'false' ? 0 : Number(v)))
      .pipe(z.number().int().min(0).max(5)),

    DATABASE_URL: z.string().url(),
    DATABASE_MIGRATION_URL: z.string().url().optional(),
    /** Connections per app instance. Keep instances x DB_POOL_MAX below Postgres max_connections. */
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),
    DB_POOL_MIN: z.coerce.number().int().min(0).max(100).default(2),
    /** How long a request waits for a free connection before failing, instead of queueing forever. */
    DB_POOL_ACQUIRE_TIMEOUT_MS: z.coerce.number().int().min(100).default(10_000),
    /** A statement running longer than this is cancelled by Postgres. */
    DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(15_000),
    /** A transaction idle (holding a connection and its locks) longer than this is terminated. */
    DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: z.coerce.number().int().min(100).default(15_000),

    JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
    BCRYPT_COST: z.coerce.number().int().min(4).max(15).default(12),
    RATE_LIMIT_ENABLED: boolString('true'),
    /** Background housekeeping (purging unverified accounts). Off in tests. */
    CLEANUP_ENABLED: boolString('true'),
    UNVERIFIED_ACCOUNT_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),

    /** Unset (or empty) runs without Redis: single instance only. See docs/DEPLOYMENT.md. */
    REDIS_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional()),

    FRONTEND_URL: z.string().url(),

    /** Left unset in development, where the local storage service and its keys are assumed. */
    S3_ENDPOINT: z.string().url().optional(),
    S3_REGION: z.string().default('us-east-1'),
    S3_BUCKET: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),

    LOOPS_API_KEY: z.string().optional(),
    LOOPS_TEMPLATE_VERIFY_EMAIL: z.string().optional(),
    LOOPS_TEMPLATE_RESET_PASSWORD: z.string().optional(),
    LOOPS_TEMPLATE_PASSWORD_CHANGED: z.string().optional(),
    LOOPS_TEMPLATE_INVITATION: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    for (const key of [
      'S3_BUCKET',
      'S3_ACCESS_KEY_ID',
      'S3_SECRET_ACCESS_KEY',
      'LOOPS_API_KEY',
      'LOOPS_TEMPLATE_VERIFY_EMAIL',
      'LOOPS_TEMPLATE_RESET_PASSWORD',
      'LOOPS_TEMPLATE_PASSWORD_CHANGED',
      'LOOPS_TEMPLATE_INVITATION',
    ] as const) {
      if (!env[key])
        ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required in production` });
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Used by ConfigModule's `validate` option: fail fast on startup with a readable message. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}
