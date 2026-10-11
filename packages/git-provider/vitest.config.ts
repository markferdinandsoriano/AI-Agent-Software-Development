import { defineConfig } from 'vitest/config';

// The project template (template/) has its own tests; they run in the sandbox, never here.
export default defineConfig({
  test: { globalSetup: ['./test/global-setup.ts'], include: ['src/**/*.test.ts', 'test/**/*.test.ts'], exclude: ['template/**', '**/node_modules/**'], testTimeout: 60_000, hookTimeout: 600_000 },
});
