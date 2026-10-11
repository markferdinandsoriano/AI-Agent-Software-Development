import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { testCredentialEnv } from '@aico/credentials/testing';
import { loadWorkerEnv, workerPoolSize } from './env.ts';
import { createTransport, transportWarning } from './transport.ts';

const base = { DATABASE_URL: 'postgresql://localhost/x' };

describe('loadWorkerEnv', () => {
  it('applies defaults (fake transport under test, claude-cli otherwise)', () => {
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test' })).toMatchObject({
      WORKER_MODEL_TRANSPORT: 'fake',
      WORKER_CONCURRENCY: 2,
      WORKER_POLL_INTERVAL_MS: 1000,
      CLAUDE_CLI_PATH: 'claude',
      WORKER_DEFAULT_RUN_BUDGET_USD: '0.50',
      WORKER_DEFAULT_DAILY_LIMIT_USD: '5.00',
      WORKER_RUN_TIMEOUT_SECONDS: 300,
      WORKER_PLANNING_RUN_TIMEOUT_SECONDS: 900,
      WORKER_HEARTBEAT_MS: 30_000,
      WORKER_QUEUE: 'orchestration',
      LOG_LEVEL: 'info',
      ARTIFACT_STORE_DRIVER: 'filesystem',
    });
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test' }).ARTIFACT_STORE_DIR).toBeUndefined();
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test' }).WORKER_HEALTH_PORT).toBeUndefined();
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'development' }).WORKER_MODEL_TRANSPORT).toBe('claude-cli');
  });

  it('accepts an absolute artifact store root and refuses a relative one or the s3 driver (REQ-16)', () => {
    expect(loadWorkerEnv({ ...base, ARTIFACT_STORE_DIR: '/srv/artifacts' }).ARTIFACT_STORE_DIR).toBe('/srv/artifacts');
    expect(() => loadWorkerEnv({ ...base, ARTIFACT_STORE_DIR: 'data/artifacts' })).toThrow(/ARTIFACT_STORE_DIR/);
    expect(() => loadWorkerEnv({ ...base, ARTIFACT_STORE_DRIVER: 's3' })).toThrow(/s3 is not implemented/);
  });

  it('reads the planning run deadline separately from the default one', () => {
    expect(loadWorkerEnv({ ...base, WORKER_PLANNING_RUN_TIMEOUT_SECONDS: '1200' }).WORKER_PLANNING_RUN_TIMEOUT_SECONDS).toBe(1200);
    expect(() => loadWorkerEnv({ ...base, WORKER_PLANNING_RUN_TIMEOUT_SECONDS: '5' })).toThrow(/WORKER_PLANNING_RUN_TIMEOUT_SECONDS/);
  });

  it('requires DATABASE_URL and validates numbers and amounts', () => {
    expect(() => loadWorkerEnv({})).toThrow(/DATABASE_URL/);
    expect(() => loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '0' })).toThrow(/WORKER_CONCURRENCY/);
    expect(() => loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '9' })).toThrow(/WORKER_CONCURRENCY/);
    expect(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '8' }).WORKER_CONCURRENCY).toBe(8);
    expect(() => loadWorkerEnv({ ...base, WORKER_DEFAULT_RUN_BUDGET_USD: 'lots' })).toThrow(/WORKER_DEFAULT_RUN_BUDGET_USD/);
    expect(() => loadWorkerEnv({ ...base, WORKER_DEFAULT_DAILY_LIMIT_USD: '-1' })).toThrow(/WORKER_DEFAULT_DAILY_LIMIT_USD/);
  });

  it('accepts a heartbeat interval from 100 ms to 30 s (cancel latency; e2e uses 500)', () => {
    expect(loadWorkerEnv({ ...base, WORKER_HEARTBEAT_MS: '500' }).WORKER_HEARTBEAT_MS).toBe(500);
    expect(() => loadWorkerEnv({ ...base, WORKER_HEARTBEAT_MS: '99' })).toThrow(/WORKER_HEARTBEAT_MS/);
    expect(() => loadWorkerEnv({ ...base, WORKER_HEARTBEAT_MS: '30001' })).toThrow(/WORKER_HEARTBEAT_MS/);
  });

  it('accepts a queue name of lowercase letters, digits, dash and underscore (tests use a private one)', () => {
    expect(loadWorkerEnv({ ...base, WORKER_QUEUE: 'smoke-1a2b_c' }).WORKER_QUEUE).toBe('smoke-1a2b_c');
    for (const bad of ['', 'Upper', 'has space', 'x'.repeat(65), '-leading']) {
      expect(() => loadWorkerEnv({ ...base, WORKER_QUEUE: bad }), bad).toThrow(/WORKER_QUEUE/);
    }
  });

  it('refuses the anthropic-api transport (not implemented)', () => {
    expect(() => loadWorkerEnv({ ...base, WORKER_MODEL_TRANSPORT: 'anthropic-api' })).toThrow(/not implemented/);
  });

  it('refuses the fake transport in production', () => {
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: 'production', WORKER_MODEL_TRANSPORT: 'fake' })).toThrow(/production/);
    expect(loadWorkerEnv({ ...base, ...testCredentialEnv(), WEB_ORIGIN: 'https://app.example.com', NODE_ENV: 'production' }).WORKER_MODEL_TRANSPORT).toBe('claude-cli');
  });
});

describe('workerPoolSize', () => {
  it('sizes the database pool to the run, deploy and integrations concurrency plus headroom for polling, heartbeats and the monitor', () => {
    expect(workerPoolSize(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '8' }))).toBe(16);
    expect(workerPoolSize(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '2', WORKER_DEPLOY_CONCURRENCY: '4' }))).toBe(12);
    expect(workerPoolSize(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '2', WORKER_INTEGRATIONS_CONCURRENCY: '4' }))).toBe(12);
  });
});

describe('createTransport', () => {
  it('builds the configured transport', () => {
    expect(createTransport(loadWorkerEnv({ ...base, NODE_ENV: 'test' })).name).toBe('fake');
    expect(createTransport(loadWorkerEnv({ ...base, NODE_ENV: 'development' })).name).toBe('claude-cli');
  });
});

describe('worker entry point', () => {
  const run = promisify(execFile);
  const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

  for (const [label, env] of [
    ['anthropic-api', { WORKER_MODEL_TRANSPORT: 'anthropic-api', NODE_ENV: 'development' }],
    ['fake in production', { WORKER_MODEL_TRANSPORT: 'fake', NODE_ENV: 'production' }],
  ] as const) {
    it(`exits non-zero with a clear message for ${label}`, async () => {
      const error = await run('pnpm', ['exec', 'tsx', 'src/main.ts'], {
        cwd: appDir,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: base.DATABASE_URL, WORKER_SKIP_DOTENV: '1', ...env },
      }).catch((caught: unknown) => caught as { code: number; stderr: string });
      expect(error).toMatchObject({ code: 1 });
      expect((error as { stderr: string }).stderr).toMatch(/WORKER_MODEL_TRANSPORT/);
    });
  }
});

describe('transportWarning', () => {
  it('warns that claude-cli bills the Claude login, with the effective limits', () => {
    const warning = transportWarning(
      loadWorkerEnv({ ...base, NODE_ENV: 'development', WORKER_DEFAULT_DAILY_LIMIT_USD: '3.00', WORKER_DEFAULT_RUN_BUDGET_USD: '0.25' }),
    );
    expect(warning).toBe(
      'Model transport is claude-cli: agent runs bill the Claude login on this machine (daily default limit $3.00, per-run cap $0.25). Set WORKER_MODEL_TRANSPORT=fake to run without cost.',
    );
  });

  it('says nothing for the fake transport', () => {
    expect(transportWarning(loadWorkerEnv({ ...base, NODE_ENV: 'test' }))).toBeNull();
  });
});
