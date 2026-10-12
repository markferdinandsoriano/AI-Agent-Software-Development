import { E2E_DATABASE_URL } from '@aico/database/testing';
import { defineConfig, devices } from '@playwright/test';
import { E2E_ARTIFACT_STORE_DIR, E2E_ENV_DIR, E2E_GIT_REPOS_DIR, E2E_WORKSPACE_DIR } from './e2e/artifact-store';
import {
  API_PORT,
  API_URL,
  ensureFakeMcpCertificate,
  FAKE_MCP_PORT,
  FAKE_MCP_TLS_CERT,
  FAKE_MCP_TLS_KEY,
  FAKE_MCP_TLS_PORT,
  FAKE_MCP_TOKEN,
  WEB_ORIGIN,
  WEB_PORT,
  WORKER_PORT,
} from './e2e/ports';

/**
 * Ports and the database come from e2e/ports.ts and E2E_DATABASE_URL, so a second run on this host can pick its own
 * (E2E_WEB_PORT, E2E_API_PORT, E2E_WORKER_PORT, E2E_FAKE_MCP_PORT). No server is ever reused: a taken port fails the run.
 */
import { E2E_CREDENTIALS_KEY, FAKE_GITHUB_URL } from './e2e/fake-github';

/**
 * Phase 6: the API enqueues deploys on the worker's deployments lane, so both use the same private queue (never the
 * development worker's `deployments`), and both count environments against the same small limits: the organization's
 * quota (3) under the host's (4), so phase6-delivery.spec.ts reaches the organization's "no free slot" copy.
 */
const E2E_DEPLOY_QUEUE = 'deployments-e2e';
const E2E_MAX_RUNNING_ENVIRONMENTS = '4';
const E2E_MAX_ENVIRONMENTS_PER_ORG = '3';
/**
 * ADR 0020: GitHub is a local fake (e2e/fake-github.ts, REST only, refused outside NODE_ENV=test), the API and the
 * worker share a fixed test credentials key and a private repositories queue (link and retarget jobs).
 */
const E2E_REPOSITORY_QUEUE = 'repositories-e2e';
const GITHUB_E2E_ENV = { GITHUB_API_URL: FAKE_GITHUB_URL, GIT_CREDENTIALS_KEY: E2E_CREDENTIALS_KEY, WORKER_REPOSITORY_QUEUE: E2E_REPOSITORY_QUEUE };

/**
 * MCP connections (ADR 0019): the API enqueues on the worker's integrations lane through a private queue, and both seal
 * and open credentials with the same key: `@aico/credentials/testing` TEST_CREDENTIAL_KEY, public and test-only (the web
 * app does not depend on that package, so the value is repeated here).
 */
const E2E_INTEGRATIONS_QUEUE = 'integrations-e2e';
const CREDENTIAL_ENV = {
  INTEGRATION_CREDENTIALS_KEY: 'dGVzdC1vbmx5LWludGVncmF0aW9uLWtleS0zMmJ5dGU=',
  INTEGRATION_CREDENTIALS_KEY_VERSION: '1',
};

// The fake MCP server's https front needs its certificate before the worker starts (NODE_EXTRA_CA_CERTS is read at boot).
ensureFakeMcpCertificate();

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  // No retries, in CI too: a retry would hide a product fault behind a green run.
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: WEB_ORIGIN, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: /responsive\.spec\.ts/ },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /responsive\.spec\.ts/ },
  ],
  webServer: [
    {
      command: 'node e2e/fake-github.ts',
      url: `${FAKE_GITHUB_URL}/__health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: { NODE_ENV: 'test' },
    },
    {
      command: 'pnpm --filter @aico/api start',
      url: `${API_URL}/api/v1/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'test',
        DATABASE_URL: E2E_DATABASE_URL,
        WEB_ORIGIN,
        API_PORT: String(API_PORT),
        // `loopback`, not `true`: `true` would let any client spoof X-Forwarded-For (recorded ruling).
        TRUST_PROXY: 'loopback',
        AUTH_RATE_LIMIT_MAX: '500',
        // The same absolute root as the worker: the API only reads what the worker wrote (A-8).
        ARTIFACT_STORE_DIR: E2E_ARTIFACT_STORE_DIR,
        WORKER_DEPLOY_QUEUE: E2E_DEPLOY_QUEUE,
        WORKER_MAX_RUNNING_ENVIRONMENTS: E2E_MAX_RUNNING_ENVIRONMENTS,
        WORKER_MAX_ENVIRONMENTS_PER_ORG: E2E_MAX_ENVIRONMENTS_PER_ORG,
        WORKER_INTEGRATIONS_QUEUE: E2E_INTEGRATIONS_QUEUE,
        ...CREDENTIAL_ENV,
        ...GITHUB_E2E_ENV,
        LOG_LEVEL: 'warn',
      },
    },
    {
      // The worker always runs the deterministic `fake` transport here: e2e must never call the real model (claude-cli
      // bills the owner's login). CLAUDE_CLI_PATH points nowhere as a second guard, and the repo .env is not loaded.
      command: 'pnpm --filter @aico/worker start',
      url: `http://127.0.0.1:${WORKER_PORT}/health`,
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
        WORKER_HEALTH_PORT: String(WORKER_PORT),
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
        // Phase 6 (key `release`): the security release review blocks candidate 1 and reports it fixed on candidate 2, so a
        // release with one fix round reaches production on its own, and with fix rounds off it waits for a decision.
        WORKER_FAKE_SCENARIOS: 'api:security_fixed_round1,web:exhaust,security-review:no_change,release:release_fixed_round1',
        WORKER_FAKE_AUDIT: 'clean',
        // Phase 7 (REQ-30): both providers are faked. Claude reports normal windows; the first Codex call fails with the
        // provider's rate-limit signal (reset 15 minutes ahead), so phase7-usage.spec.ts sees a deferred run, a waiting
        // task and an exhausted Codex window. Only that spec registers a Codex agent.
        WORKER_FAKE_USAGE: 'openai:rate_limited_once:900',
        // Phase 6: staging and production run on the fake deployment driver (no Podman), on a private deployments lane.
        WORKER_DEPLOY_DRIVER: 'fake',
        WORKER_FAKE_DEPLOY: 'healthy',
        WORKER_DEPLOY_QUEUE: E2E_DEPLOY_QUEUE,
        WORKER_MAX_RUNNING_ENVIRONMENTS: E2E_MAX_RUNNING_ENVIRONMENTS,
        WORKER_MAX_ENVIRONMENTS_PER_ORG: E2E_MAX_ENVIRONMENTS_PER_ORG,
        WORKER_ENV_DIR: E2E_ENV_DIR,
        WORKER_ENV_HEALTH_INTERVAL_MS: '5000',
        // MCP connections: the private integrations lane, the shared test key, the OAuth redirect URI on this web
        // origin, loopback MCP servers allowed (the fake; refused under NODE_ENV=production), and the fake's https
        // front trusted through its self-signed certificate.
        WORKER_INTEGRATIONS_QUEUE: E2E_INTEGRATIONS_QUEUE,
        ...CREDENTIAL_ENV,
        WEB_ORIGIN,
        WORKER_MCP_ALLOW_LOOPBACK: 'true',
        NODE_EXTRA_CA_CERTS: FAKE_MCP_TLS_CERT,
        ...GITHUB_E2E_ENV,
        LOG_LEVEL: 'warn',
      },
    },
    {
      command: `pnpm exec next start --port ${WEB_PORT}`,
      url: `${WEB_ORIGIN}/login`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { NODE_ENV: 'production', API_URL, NEXT_DIST_DIR: '.next-e2e' },
    },
    {
      // The fake MCP + OAuth server (3 ClickUp lists; "Sprint backlog" holds 5 tasks), plain http on loopback.
      command: 'pnpm --filter @aico/mcp-client fake-server',
      url: `http://127.0.0.1:${FAKE_MCP_PORT}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: { FAKE_MCP_PORT: String(FAKE_MCP_PORT), FAKE_MCP_HOST: '127.0.0.1', FAKE_MCP_TOKEN },
    },
    {
      // Its https front: the URL the specs type into Add server (e2e/ports.ts FAKE_MCP_URL). The platform accepts
      // https server URLs only.
      command: 'node e2e/fake-mcp-tls.ts',
      url: `https://127.0.0.1:${FAKE_MCP_TLS_PORT}/health`,
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        FAKE_MCP_TLS_PORT: String(FAKE_MCP_TLS_PORT),
        FAKE_MCP_PORT: String(FAKE_MCP_PORT),
        FAKE_MCP_TLS_CERT,
        FAKE_MCP_TLS_KEY,
      },
    },
  ],
});
