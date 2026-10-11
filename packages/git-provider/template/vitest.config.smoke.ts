import { defineConfig } from 'vitest/config';

// Smoke tests against a deployed release (template v3). The workspace is mounted read-only, so the cache lives under
// /tmp; the orchestrator reads the JSON results as evidence for the QA release verification (never trusted).
export default defineConfig({
  cacheDir: '/tmp/vitest-smoke-cache',
  test: {
    include: ['smoke/**/*.smoke.test.ts'],
    environment: 'node',
    testTimeout: 15_000,
    reporters: ['default', 'json'],
    outputFile: { json: '.aico/smoke-results.json' },
  },
});
