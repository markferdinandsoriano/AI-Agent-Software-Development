import { E2E_DATABASE_URL } from '@aico/database/testing';
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  // No retries, in CI too: a retry would hide a product fault behind a green run.
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: 'http://localhost:3100', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: /responsive\.spec\.ts/ },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /responsive\.spec\.ts/ },
  ],
  webServer: [
    {
      command: 'pnpm --filter @aico/api start',
      url: 'http://127.0.0.1:4100/api/v1/health',
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'test',
        DATABASE_URL: E2E_DATABASE_URL,
        WEB_ORIGIN: 'http://localhost:3100',
        API_PORT: '4100',
        // `loopback`, not `true`: `true` would let any client spoof X-Forwarded-For (recorded ruling).
        TRUST_PROXY: 'loopback',
        AUTH_RATE_LIMIT_MAX: '500',
        LOG_LEVEL: 'warn',
      },
    },
    {
      command: 'pnpm exec next start --port 3100',
      url: 'http://localhost:3100/login',
      reuseExistingServer: false,
      timeout: 120_000,
      env: { NODE_ENV: 'production', API_URL: 'http://127.0.0.1:4100', NEXT_DIST_DIR: '.next-e2e' },
    },
  ],
});
