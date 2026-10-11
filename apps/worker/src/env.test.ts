import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { deprecatedConfigWarnings, loadWorkerEnv, workerPoolSize } from './env.ts';
import { cliVersionWarnings, createTransports, transportWarning } from './transport.ts';

const base = { DATABASE_URL: 'postgresql://localhost/x' };

describe('loadWorkerEnv', () => {
  it('applies defaults (fake transport under test, cli otherwise)', () => {
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test' })).toMatchObject({
      WORKER_MODEL_TRANSPORT: 'fake',
      WORKER_CONCURRENCY: 2,
      WORKER_POLL_INTERVAL_MS: 1000,
      CLAUDE_CLI_PATH: 'claude',
      CODEX_CLI_PATH: 'codex',
      WORKER_FAKE_USAGE: '',
      WORKER_RUN_TIMEOUT_SECONDS: 300,
      WORKER_PLANNING_RUN_TIMEOUT_SECONDS: 900,
      WORKER_HEARTBEAT_MS: 30_000,
      WORKER_QUEUE: 'orchestration',
      LOG_LEVEL: 'info',
      ARTIFACT_STORE_DRIVER: 'filesystem',
    });
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test' }).ARTIFACT_STORE_DIR).toBeUndefined();
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test' }).WORKER_HEALTH_PORT).toBeUndefined();
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'development' }).WORKER_MODEL_TRANSPORT).toBe('cli');
  });

  it('accepts claude-cli as an alias of cli, and the removed dollar variables, each with one warning (REQ-3, REQ-17, AC-3)', () => {
    const source = { ...base, NODE_ENV: 'development', WORKER_MODEL_TRANSPORT: 'claude-cli', WORKER_DEFAULT_DAILY_LIMIT_USD: '5', WORKER_DEFAULT_RUN_BUDGET_USD: '0.50' };
    const env = loadWorkerEnv(source);
    expect(env.WORKER_MODEL_TRANSPORT).toBe('cli');
    expect(env).not.toHaveProperty('WORKER_DEFAULT_DAILY_LIMIT_USD');
    const warnings = deprecatedConfigWarnings(source);
    expect(warnings).toHaveLength(3);
    expect(warnings.filter((w) => /no longer used/.test(w))).toHaveLength(2);
    expect(warnings.some((w) => /alias of cli/.test(w))).toBe(true);
    expect(deprecatedConfigWarnings(base)).toEqual([]);
  });

  it('accepts WORKER_FAKE_USAGE only with the fake transport and outside production (REQ-30)', () => {
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test', WORKER_FAKE_USAGE: 'openai:rate_limited_once:900' }).WORKER_FAKE_USAGE).toBe('openai:rate_limited_once:900');
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: 'development', WORKER_FAKE_USAGE: 'openai:exhausted' })).toThrow(/WORKER_FAKE_USAGE/);
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: 'production', WORKER_MODEL_TRANSPORT: 'fake', WORKER_FAKE_USAGE: 'openai:exhausted' })).toThrow(/WORKER_FAKE_USAGE/);
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: 'test', WORKER_FAKE_USAGE: 'gemini:exhausted' })).toThrow(/WORKER_FAKE_USAGE/);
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
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'production' }).WORKER_MODEL_TRANSPORT).toBe('cli');
  });
});

describe('workerPoolSize', () => {
  it('sizes the database pool to the run and deploy concurrency plus headroom for polling, heartbeats and the monitor', () => {
    expect(workerPoolSize(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '8' }))).toBe(14);
    expect(workerPoolSize(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '2', WORKER_DEPLOY_CONCURRENCY: '4' }))).toBe(10);
  });
});

describe('createTransports (REQ-16)', () => {
  it('routes Claude models to claude-cli and Codex models to codex-cli, and fakes both under test', () => {
    const cli = createTransports(loadWorkerEnv({ ...base, NODE_ENV: 'development' }));
    expect(cli.forProvider('anthropic').name).toBe('claude-cli');
    expect(cli.forProvider('openai').name).toBe('codex-cli');
    const fake = createTransports(loadWorkerEnv({ ...base, NODE_ENV: 'test' }));
    expect(fake.forProvider('anthropic').name).toBe('fake');
    expect(fake.forProvider('openai')).toBe(fake.forProvider('anthropic'));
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
  it('warns that cli uses the subscription logins on this machine (no dollar figures)', () => {
    const warning = transportWarning(
      loadWorkerEnv({ ...base, NODE_ENV: 'development' }),
    );
    expect(warning).toBe(
      'Model transport is cli: agent runs use the Claude and Codex subscription logins on this machine and count against their usage windows. Set WORKER_MODEL_TRANSPORT=fake to run without them.',
    );
  });

  it('warns about a missing or unverified CLI (REQ-29)', () => {
    expect(cliVersionWarnings({ claude: '2.1.296', codex: '0.154.0' })).toEqual([]);
    const warnings = cliVersionWarnings({ claude: null, codex: '0.155.0' });
    expect(warnings[0]).toMatch(/Claude CLI \(claude\) was not found/);
    expect(warnings[1]).toMatch(/Codex CLI is 0.155.0/);
  });

  it('says nothing for the fake transport', () => {
    expect(transportWarning(loadWorkerEnv({ ...base, NODE_ENV: 'test' }))).toBeNull();
  });
});
