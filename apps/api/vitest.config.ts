import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['@aico/test-support/no-concurrent-pg-queries', './test/setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
