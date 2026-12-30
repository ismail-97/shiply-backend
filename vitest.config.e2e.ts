import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => ({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // Every file resets the same test database and sets process.env, so files must not run in parallel.
    fileParallelism: false,
    testTimeout: 20_000, // the browser tests may be running at the same time
    hookTimeout: 60_000, // booting the app and migrating a fresh schema can be slow on a cold machine
    // Load every variable from .env (not just VITE_-prefixed) into the test process.
    env: loadEnv(mode, process.cwd(), ''),
  },
}));
