import path from 'node:path';
import { z } from 'zod';
import { ARTIFACT_STORE_DRIVERS } from '@aico/artifact-store';
import { type CredentialKeys, CredentialKeyError, INTEGRATION_CREDENTIALS_KEY_PREFIX, loadOptionalCredentialKeys } from '@aico/credentials';
import { parseFakeScenarios } from '@aico/agent-runtime';
import { parsePortRange, PLATFORM_PORTS, portRangeProblem } from '@aico/execution-sandbox';
import { DEFAULT_DEPLOY_CONCURRENCY } from '@aico/orchestration';
import { DEFAULT_DAILY_LIMIT_USD, DEFAULT_RUN_BUDGET_USD, defaultEnvironmentsPerOrganization, DEPLOYMENTS_QUEUE, INTEGRATIONS_QUEUE, MODEL_TRANSPORTS, ORCHESTRATION_QUEUE } from '@aico/shared';

const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

/** WORKER_INTEGRATIONS_CONCURRENCY's default (REQ-42). */
export const DEFAULT_INTEGRATIONS_CONCURRENCY = 2;
const queueName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Lowercase letters, digits, - and _ (at most 64)');
const commaList = (item: RegExp, message: string) =>
  z
    .string()
    .default('')
    .transform((value) => value.split(',').map((part) => part.trim()).filter(Boolean))
    .pipe(z.array(z.string().regex(item, message)).max(100));
const absolutePath = z
  .string()
  .min(1)
  .refine((value) => path.isAbsolute(value), 'Must be an absolute path');

export const workerEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_URL: z.string().min(1),
    /** Defaults to `fake` under NODE_ENV=test and `claude-cli` otherwise (ADR 0007). */
    WORKER_MODEL_TRANSPORT: z.enum(MODEL_TRANSPORTS).optional(),
    /** Capped at 8: each in-flight run holds a model call and needs pool headroom (see workerPoolSize). */
    WORKER_CONCURRENCY: int(1, 8).default(2),
    /**
     * The job queue to poll. Must stay `orchestration` (where the API enqueues) in every deployment; tests start the
     * built worker on a private queue so it never claims another test's jobs.
     */
    WORKER_QUEUE: queueName.default(ORCHESTRATION_QUEUE),
    WORKER_POLL_INTERVAL_MS: int(50, 60_000).default(1000),
    CLAUDE_CLI_PATH: z.string().min(1).default('claude'),
    /** Transport cap per run for agents without a daily cost limit (A-6). */
    WORKER_DEFAULT_RUN_BUDGET_USD: z
      .string()
      .regex(/^\d{1,4}(\.\d{1,6})?$/, 'Expected a USD amount such as 0.50')
      .default(DEFAULT_RUN_BUDGET_USD),
    /** Daily cost ceiling for agents whose configuration sets no dailyCostLimitUsd. */
    WORKER_DEFAULT_DAILY_LIMIT_USD: z
      .string()
      .regex(/^\d{1,6}(\.\d{1,2})?$/, 'Expected a USD amount such as 5.00')
      .default(DEFAULT_DAILY_LIMIT_USD),
    WORKER_RUN_TIMEOUT_SECONDS: int(10, 3600).default(300),
    /** Deadline for Product Manager and Engineering Lead runs (large outputs; a real Eng Lead call took 194 s). */
    WORKER_PLANNING_RUN_TIMEOUT_SECONDS: int(10, 3600).default(900),
    /**
     * Lease renewal interval; each heartbeat also checks for an owner cancel, so it bounds cancel latency (REQ-6).
     * The lease (120 s) stays far longer than two heartbeats.
     */
    WORKER_HEARTBEAT_MS: int(100, 30_000).default(30_000),
    /** Simulated latency for the fake transport (e2e can observe running tasks). */
    WORKER_FAKE_DELAY_MS: int(0, 600_000).default(0),
    /** When set, serves GET /health (readiness for the e2e harness). */
    WORKER_HEALTH_PORT: int(0, 65_535).optional(),
    WORKER_HEALTH_HOST: z.string().min(1).default('127.0.0.1'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    /** Artifact store driver (ADR 0009): `filesystem`; `s3` is reserved and refused. */
    ARTIFACT_STORE_DRIVER: z.enum(ARTIFACT_STORE_DRIVERS).default('filesystem'),
    /** Absolute root of the filesystem store; default `<repo>/.data/artifacts` (A-8). Must match the API's. */
    ARTIFACT_STORE_DIR: absolutePath.optional(),
    // ---- Phase 4: engineering runs (ADRs 0010, 0011) ----
    /** `podman` (rootless; default) or `fake` (tests and e2e; refused in production). Default `fake` under NODE_ENV=test. */
    WORKER_SANDBOX_DRIVER: z.enum(['podman', 'fake']).optional(),
    /** Pulled once if missing and pinned by digest at worker start. */
    WORKER_SANDBOX_IMAGE: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._/:@-]{0,254}$/, 'An image reference such as docker.io/library/node:24-alpine')
      .default('docker.io/library/node:24-alpine'),
    /** Containers running at once across the worker (each up to 1 GB and 2 CPUs, REQ-31). */
    WORKER_SANDBOX_CONCURRENCY: int(1, 8).default(2),
    /** Limit of each install, build or test step. */
    WORKER_SANDBOX_STEP_TIMEOUT_SECONDS: int(10, 3600).default(300),
    /** Largest file a sandbox step may write (RLIMIT_FSIZE, S-M1). */
    WORKER_SANDBOX_MAX_FILE_BYTES: int(1024 * 1024, 16 * 1024 * 1024 * 1024).default(512 * 1024 * 1024),
    /** A step is stopped when its workspace grows past this; changes over it are rejected before `git add` (S-M1). */
    WORKER_SANDBOX_MAX_WORKSPACE_BYTES: int(64 * 1024 * 1024, 64 * 1024 * 1024 * 1024).default(2 * 1024 * 1024 * 1024),
    /** Absolute root of the shared npm caches (one per lockfile, read-only once warm, P1); default `<repo>/.data/npm-cache`. */
    WORKER_NPM_CACHE_DIR: absolutePath.optional(),
    /** Simulated duration of each fake sandbox step (e2e). */
    WORKER_FAKE_SANDBOX_DELAY_MS: int(0, 600_000).default(0),
    /** `local` (bare repositories on this host; default) or `github` (needs GITHUB_TOKEN and GITHUB_OWNER). */
    WORKER_GIT_PROVIDER: z.enum(['local', 'github']).default('local'),
    /** Fine-grained token for the github provider: read by the worker only, never logged, never given to agents. */
    GITHUB_TOKEN: z.string().min(1).optional(),
    /** User or organization that owns the project repositories (github provider). */
    GITHUB_OWNER: z
      .string()
      .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, 'A GitHub user or organization name')
      .optional(),
    /**
     * github provider: create project repositories public (`true`) instead of private (default `false`). On GitHub
     * Free, protecting `main` on a private repository is refused, so set it for throwaway sandbox repositories only.
     */
    WORKER_GITHUB_PUBLIC_REPOSITORIES: z
      .enum(['true', 'false'], 'Expected true or false')
      .default('false')
      .transform((value) => value === 'true'),
    /** Absolute directory of the local provider's bare repositories; default `<repo>/.data/repos`. */
    WORKER_GIT_REPOS_DIR: absolutePath.optional(),
    /** Absolute directory of run workspaces and their git dirs; default `<repo>/.data/workspaces`. */
    WORKER_WORKSPACE_DIR: absolutePath.optional(),
    /**
     * Whole-run deadline of a coding run (model calls, checks, reviews, remediation and merge). Phase 5: default 7200 s,
     * at most 14400 s (REQ-52); one deadline covers everything.
     */
    WORKER_CODING_RUN_TIMEOUT_SECONDS: int(60, 14_400).default(7200),
    /** Cap of one coding model call within that deadline. */
    WORKER_CODING_CALL_TIMEOUT_SECONDS: int(30, 3600).default(900),
    /** Phase 5: cap of one review call (security or QA), within the coding run's deadline (REQ-52). */
    WORKER_REVIEW_CALL_TIMEOUT_SECONDS: int(30, 3600).default(600),
    /**
     * Test-only (REQ-73): scripted fake-transport behaviours per fake task key, `api:security_fixed_round1,web:exhaust`.
     * Requires the fake transport; refused in production.
     */
    WORKER_FAKE_SCENARIOS: z.string().max(1000).default(''),
    /** Test-only: the fake sandbox's dependency audit result (`clean`, `high` advisory, or `error`). Refused in production. */
    WORKER_FAKE_AUDIT: z.enum(['clean', 'high', 'error']).default('clean'),
    // ---- Phase 6: releases and environments (ADRs 0015-0017) ----
    /** `podman` (rootless; default) or `fake` (tests and e2e; refused in production). Default `fake` under NODE_ENV=test. */
    WORKER_DEPLOY_DRIVER: z.enum(['podman', 'fake']).optional(),
    /** The deployments lane's queue (A-30): `deployments` everywhere; tests use a private one. Must match the API's. */
    WORKER_DEPLOY_QUEUE: queueName.default(DEPLOYMENTS_QUEUE),
    /** Host ports of environment edges (127.0.0.1 only), validated against the platform's ports (REQ-39). */
    WORKER_ENV_PORT_RANGE: z.string().default('20000-20999'),
    /** Ports never allocated inside the range (comma list). */
    WORKER_RESERVED_PORTS: commaList(/^[0-9]{1,5}$/, 'A port number').transform((ports) => ports.map(Number)),
    /** Cookie names the edge strips from requests to apps (must include the API's SESSION_COOKIE_NAME). */
    WORKER_PLATFORM_COOKIE_NAMES: z
      .string()
      .default('aico_session')
      .transform((value) => value.split(',').map((part) => part.trim()).filter(Boolean))
      .pipe(z.array(z.string().regex(/^[A-Za-z0-9_-]+$/, 'Letters, digits, - and _')).min(1).max(20)),
    /** Environments with desiredState running across the host (REQ-86). Must match the API's. */
    WORKER_MAX_RUNNING_ENVIRONMENTS: int(1, 50).default(6),
    /**
     * S6-3: environments one organization may have desired running (at most WORKER_MAX_RUNNING_ENVIRONMENTS; default 3,
     * or the host's limit when lower). Must match the API's.
     */
    WORKER_MAX_ENVIRONMENTS_PER_ORG: int(1, 50).optional(),
    /** Deploy operations at once on the deployments lane (REQ-79; F4: default 2, so a slow deploy leaves a slot for a rollback). */
    WORKER_DEPLOY_CONCURRENCY: int(1, 4).default(DEFAULT_DEPLOY_CONCURRENCY),
    /** Whole deadline of a release run (REQ-24). */
    WORKER_RELEASE_RUN_TIMEOUT_SECONDS: int(300, 14_400).default(3600),
    /** Health monitor interval (REQ-82). */
    WORKER_ENV_HEALTH_INTERVAL_MS: int(5_000, 3_600_000).default(60_000),
    /** Newest releases per project whose images are kept besides every environment's current and previous (REQ-83). */
    WORKER_RELEASE_IMAGE_RETENTION: int(1, 20).default(3),
    /** Test-only: the fake deployment driver's health and smoke outcome. Refused unless the fake driver, and in production. */
    WORKER_FAKE_DEPLOY: z.enum(['healthy', 'unhealthy', 'smoke_fail']).default('healthy'),
    /** Absolute directory of the environments' edge run directories; default `<repo>/.data/environments`. */
    WORKER_ENV_DIR: absolutePath.optional(),
    // ---- MCP connections and board import (ADR 0019) ----
    /** The integrations lane's queue: `integrations` everywhere; tests use a private one. Must match the API's. */
    WORKER_INTEGRATIONS_QUEUE: queueName.default(INTEGRATIONS_QUEUE),
    /** MCP and OAuth jobs at once on the integrations lane (REQ-42). */
    WORKER_INTEGRATIONS_CONCURRENCY: int(1, 4).default(DEFAULT_INTEGRATIONS_CONCURRENCY),
    /**
     * Development and e2e only: MCP servers on loopback addresses (and plain http to them) are allowed. Refused under
     * NODE_ENV=production (REQ-38).
     */
    WORKER_MCP_ALLOW_LOOPBACK: z
      .enum(['true', 'false'], 'Expected true or false')
      .default('false')
      .transform((value) => value === 'true'),
    /**
     * The web app's origin (C-13): the OAuth redirect URI is `${WEB_ORIGIN}/mcp/oauth/callback`. Must equal the API's
     * WEB_ORIGIN. Required in production when the credential key is set; defaults to http://localhost:3000 elsewhere.
     */
    WEB_ORIGIN: z
      .url()
      .refine((value) => URL.canParse(value) && ['http:', 'https:'].includes(new URL(value).protocol) && new URL(value).origin !== 'null', 'Must be an http(s) origin')
      .optional(),
  })
  .transform((env) => ({
    ...env,
    WORKER_MODEL_TRANSPORT: env.WORKER_MODEL_TRANSPORT ?? (env.NODE_ENV === 'test' ? 'fake' : 'claude-cli'),
    WORKER_SANDBOX_DRIVER: env.WORKER_SANDBOX_DRIVER ?? (env.NODE_ENV === 'test' ? 'fake' : 'podman'),
    WORKER_DEPLOY_DRIVER: env.WORKER_DEPLOY_DRIVER ?? (env.NODE_ENV === 'test' ? 'fake' : 'podman'),
  }))
  .superRefine((env, ctx) => {
    if (env.WORKER_MODEL_TRANSPORT === 'anthropic-api') {
      ctx.addIssue({
        code: 'custom',
        path: ['WORKER_MODEL_TRANSPORT'],
        message: 'anthropic-api is not implemented yet (ADR 0007); use claude-cli',
      });
    }
    if (env.ARTIFACT_STORE_DRIVER === 's3') {
      ctx.addIssue({
        code: 'custom',
        path: ['ARTIFACT_STORE_DRIVER'],
        message: 's3 is not implemented yet (ADR 0009); use filesystem',
      });
    }
    if (env.WORKER_SANDBOX_DRIVER === 'fake' && env.NODE_ENV === 'production') {
      ctx.addIssue({ code: 'custom', path: ['WORKER_SANDBOX_DRIVER'], message: 'fake runs no checks and is refused in production' });
    }
    if (env.WORKER_GIT_PROVIDER === 'github') {
      if (env.NODE_ENV === 'test') {
        ctx.addIssue({ code: 'custom', path: ['WORKER_GIT_PROVIDER'], message: 'github creates real repositories and is refused under NODE_ENV=test' });
      }
      if (!env.GITHUB_TOKEN) ctx.addIssue({ code: 'custom', path: ['GITHUB_TOKEN'], message: 'Required when WORKER_GIT_PROVIDER=github' });
      if (!env.GITHUB_OWNER) ctx.addIssue({ code: 'custom', path: ['GITHUB_OWNER'], message: 'Required when WORKER_GIT_PROVIDER=github' });
    }
    if (env.WORKER_FAKE_SCENARIOS !== '') {
      if (env.WORKER_MODEL_TRANSPORT !== 'fake' || env.NODE_ENV === 'production') {
        ctx.addIssue({ code: 'custom', path: ['WORKER_FAKE_SCENARIOS'], message: 'is a test knob of the fake transport and is refused otherwise and in production' });
      } else {
        try {
          parseFakeScenarios(env.WORKER_FAKE_SCENARIOS);
        } catch (error) {
          ctx.addIssue({ code: 'custom', path: ['WORKER_FAKE_SCENARIOS'], message: error instanceof Error ? error.message : 'invalid' });
        }
      }
    }
    if (env.WORKER_FAKE_AUDIT !== 'clean' && (env.WORKER_SANDBOX_DRIVER !== 'fake' || env.NODE_ENV === 'production')) {
      ctx.addIssue({ code: 'custom', path: ['WORKER_FAKE_AUDIT'], message: 'is a test knob of the fake sandbox and is refused otherwise and in production' });
    }
    if (env.WORKER_DEPLOY_DRIVER === 'fake' && env.NODE_ENV === 'production') {
      ctx.addIssue({ code: 'custom', path: ['WORKER_DEPLOY_DRIVER'], message: 'fake runs no environments and is refused in production' });
    }
    if (env.WORKER_MAX_ENVIRONMENTS_PER_ORG !== undefined && env.WORKER_MAX_ENVIRONMENTS_PER_ORG > env.WORKER_MAX_RUNNING_ENVIRONMENTS) {
      ctx.addIssue({ code: 'custom', path: ['WORKER_MAX_ENVIRONMENTS_PER_ORG'], message: 'must not exceed WORKER_MAX_RUNNING_ENVIRONMENTS' });
    }
    if (env.WORKER_FAKE_DEPLOY !== 'healthy' && (env.WORKER_DEPLOY_DRIVER !== 'fake' || env.NODE_ENV === 'production')) {
      ctx.addIssue({ code: 'custom', path: ['WORKER_FAKE_DEPLOY'], message: 'is a test knob of the fake deployment driver and is refused otherwise and in production' });
    }
    const range = parsePortRange(env.WORKER_ENV_PORT_RANGE);
    if (!range) {
      ctx.addIssue({ code: 'custom', path: ['WORKER_ENV_PORT_RANGE'], message: 'Expected a range such as 20000-20999' });
    } else {
      const problem = portRangeProblem(range, forbiddenPorts(env));
      if (problem) ctx.addIssue({ code: 'custom', path: ['WORKER_ENV_PORT_RANGE'], message: problem });
      else if (range.to - range.from + 1 <= env.WORKER_RESERVED_PORTS.filter((p) => p >= range.from && p <= range.to).length) {
        ctx.addIssue({ code: 'custom', path: ['WORKER_RESERVED_PORTS'], message: 'reserves every port of WORKER_ENV_PORT_RANGE' });
      }
    }
    if (env.WORKER_MCP_ALLOW_LOOPBACK && env.NODE_ENV === 'production') {
      ctx.addIssue({ code: 'custom', path: ['WORKER_MCP_ALLOW_LOOPBACK'], message: 'lets MCP traffic reach this host and is refused in production' });
    }
    if (env.NODE_ENV === 'production' && env.WEB_ORIGIN !== undefined && new URL(env.WEB_ORIGIN).protocol !== 'https:') {
      ctx.addIssue({ code: 'custom', path: ['WEB_ORIGIN'], message: 'must be https in production' });
    }
    if (env.WORKER_MODEL_TRANSPORT === 'fake' && env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['WORKER_MODEL_TRANSPORT'],
        message: 'fake is a test transport and is refused in production',
      });
    }
  });

/**
 * ADR 0019 (REQ-41, C-14): `integrationCredentialKeys` are the keys sealing MCP credentials, from
 * INTEGRATION_CREDENTIALS_KEY, INTEGRATION_CREDENTIALS_KEY_VERSION and INTEGRATION_CREDENTIALS_KEY_V<n> (read by
 * @aico/credentials, so the schema never holds them). Required in production; elsewhere null when unset, and the worker
 * runs without the integrations lane.
 */
export type WorkerEnv = z.output<typeof workerEnvSchema> & { integrationCredentialKeys: CredentialKeys | null };

export function loadWorkerEnv(source: Record<string, string | undefined> = process.env): WorkerEnv {
  const result = workerEnvSchema.safeParse(source);
  if (!result.success) throw new Error(`Invalid worker configuration:\n${z.prettifyError(result.error)}`);
  let integrationCredentialKeys: CredentialKeys | null;
  try {
    integrationCredentialKeys = loadOptionalCredentialKeys(source, INTEGRATION_CREDENTIALS_KEY_PREFIX);
  } catch (error) {
    // The message names the variable, never its value.
    if (error instanceof CredentialKeyError) throw new Error(`Invalid worker configuration:\n✖ ${error.message}`);
    throw error;
  }
  if (integrationCredentialKeys === null && result.data.NODE_ENV === 'production') {
    throw new Error(
      `Invalid worker configuration:\n✖ ${INTEGRATION_CREDENTIALS_KEY_PREFIX} is required in production (32 bytes, base64; generate one with: openssl rand -base64 32)`,
    );
  }
  if (integrationCredentialKeys !== null && result.data.NODE_ENV === 'production' && result.data.WEB_ORIGIN === undefined) {
    throw new Error('Invalid worker configuration:\n✖ WEB_ORIGIN is required in production (the OAuth redirect URI of MCP sign-in)');
  }
  return { ...result.data, integrationCredentialKeys };
}

/** The OAuth redirect URI of MCP sign-in (served by the web app, which forwards to the API). */
export function mcpOAuthRedirectUri(env: Pick<WorkerEnv, 'WEB_ORIGIN'>): string {
  return new URL('/mcp/oauth/callback', env.WEB_ORIGIN ?? 'http://localhost:3000').href;
}

/** The ports an environment range must not contain (REQ-39): the platform's, the health port and the database's. */
function forbiddenPorts(env: { WORKER_HEALTH_PORT?: number | undefined; DATABASE_URL: string }): { port: number; name: string }[] {
  const ports = PLATFORM_PORTS.map((port) => ({ port, name: 'a platform port' }));
  if (env.WORKER_HEALTH_PORT) ports.push({ port: env.WORKER_HEALTH_PORT, name: 'WORKER_HEALTH_PORT' });
  const dbPort = databasePort(env.DATABASE_URL);
  if (dbPort !== null) ports.push({ port: dbPort, name: 'the DATABASE_URL port' });
  return ports;
}

function databasePort(url: string): number | null {
  try {
    const parsed = new URL(url);
    return parsed.port ? Number(parsed.port) : 5432;
  } catch {
    return null;
  }
}

/** The validated environment port range (env validation guarantees it parses). */
export function envPortRange(env: Pick<WorkerEnv, 'WORKER_ENV_PORT_RANGE'>): { from: number; to: number } {
  return parsePortRange(env.WORKER_ENV_PORT_RANGE) ?? { from: 20000, to: 20999 };
}

/**
 * One connection per in-flight run's transactions, per deploy operation and per integration job, plus headroom for the
 * poll loops, the reapers, heartbeats and the health monitor (ADR 0017, C-11: concurrency + deploy concurrency +
 * integrations concurrency + 4).
 */
export function workerPoolSize(
  env: Pick<WorkerEnv, 'WORKER_CONCURRENCY'> & Partial<Pick<WorkerEnv, 'WORKER_DEPLOY_CONCURRENCY' | 'WORKER_INTEGRATIONS_CONCURRENCY'>>,
): number {
  return env.WORKER_CONCURRENCY + (env.WORKER_DEPLOY_CONCURRENCY ?? DEFAULT_DEPLOY_CONCURRENCY) + (env.WORKER_INTEGRATIONS_CONCURRENCY ?? DEFAULT_INTEGRATIONS_CONCURRENCY) + 4;
}

/**
 * S6-3: the run cap of an organization whose `maxConcurrentRuns` is null: half the worker's concurrency, rounded up, so
 * one organization never holds every run slot of the shared host (an owner may set a higher cap, up to the worker's).
 */
export function defaultOrganizationRunCap(env: Pick<WorkerEnv, 'WORKER_CONCURRENCY'>): number {
  return Math.ceil(env.WORKER_CONCURRENCY / 2);
}

/** S6-3: the per-organization environment limit in force (WORKER_MAX_ENVIRONMENTS_PER_ORG, or its default). */
export function maxEnvironmentsPerOrganization(env: Pick<WorkerEnv, 'WORKER_MAX_RUNNING_ENVIRONMENTS' | 'WORKER_MAX_ENVIRONMENTS_PER_ORG'>): number {
  return env.WORKER_MAX_ENVIRONMENTS_PER_ORG ?? defaultEnvironmentsPerOrganization(env.WORKER_MAX_RUNNING_ENVIRONMENTS);
}
