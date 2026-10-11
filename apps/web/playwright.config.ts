import { E2E_DATABASE_URL } from '@aico/database/testing';
import { defineConfig, devices } from '@playwright/test';
import { E2E_ARTIFACT_STORE_DIR, E2E_GIT_REPOS_DIR, E2E_WORKSPACE_DIR } from './e2e/artifact-store';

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
        // The same absolute root as the worker: the API only reads what the worker wrote (A-8).
        ARTIFACT_STORE_DIR: E2E_ARTIFACT_STORE_DIR,
        LOG_LEVEL: 'warn',
      },
    },
    {
      // The worker always runs the deterministic `fake` transport here: e2e must never call the real model (claude-cli
      // bills the owner's login). CLAUDE_CLI_PATH points nowhere as a second guard, and the repo .env is not loaded.
      command: 'pnpm --filter @aico/worker start',
      url: 'http://127.0.0.1:4200/health',
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'test',
        DATABASE_URL: E2E_DATABASE_URL,
        WORKER_SKIP_DOTENV: '1',
        WORKER_MODEL_TRANSPORT: 'fake',
        CLAUDE_CLI_PATH: '/nonexistent/claude-must-not-run-in-e2e',
        WORKER_POLL_INTERVAL_MS: '200',
        // Slow enough that the project page is seen in progress, paused or cancelled mid-run, and updated live.
        WORKER_FAKE_DELAY_MS: '2500',
        // Each heartbeat checks for an owner cancel: a short one lets the cancel e2e stop a run within a second.
        WORKER_HEARTBEAT_MS: '500',
        WORKER_HEALTH_PORT: '4200',
        WORKER_HEALTH_HOST: '127.0.0.1',
        ARTIFACT_STORE_DIR: E2E_ARTIFACT_STORE_DIR,
        // Phase 4 engineering runs: the fake sandbox (no Podman, no network) and the local git provider (bare
        // repositories on this host), each in its own e2e directory. github is refused under NODE_ENV=test anyway.
        WORKER_SANDBOX_DRIVER: 'fake',
        WORKER_FAKE_SANDBOX_DELAY_MS: '300',
        WORKER_GIT_PROVIDER: 'local',
        WORKER_GIT_REPOS_DIR: E2E_GIT_REPOS_DIR,
        WORKER_WORKSPACE_DIR: E2E_WORKSPACE_DIR,
        // Phase 5 test knobs of the fake transport and sandbox (refused outside tests). Scenarios are keyed by the fake
        // Eng Lead plan's task keys: the API's security finding is fixed after one round, the web task's finding never
        // is (the gate goes to the owner), and the security task needs no change. They act through the security review
        // only, so flows that aren't about the quality gate turn reviews off (helpers.ts REVIEWS_OFF).
        WORKER_FAKE_SCENARIOS: 'api:security_fixed_round1,web:exhaust,security-review:no_change',
        WORKER_FAKE_AUDIT: 'clean',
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
