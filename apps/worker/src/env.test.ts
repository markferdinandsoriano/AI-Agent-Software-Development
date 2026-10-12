import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { Logger } from '@aico/observability';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { testCredentialEnv } from '@aico/credentials/testing';
import { codexIoDir, codexIoDirProblem, deprecatedConfigWarnings, loadWorkerEnv, workerPoolSize } from './env.ts';
import { cliVersionWarnings, createCodexRateLimitReader, createTransports, readCodexWindowsAtStart, transportWarning } from './transport.ts';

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
    expect(loadWorkerEnv({ ...base, ...testCredentialEnv(), WEB_ORIGIN: 'https://app.example.com', NODE_ENV: 'production' }).WORKER_MODEL_TRANSPORT).toBe('cli');
  });
});

describe('workerPoolSize', () => {
  it('sizes the database pool to the run, deploy, integrations and repository concurrency plus headroom for polling, heartbeats and the monitor', () => {
    expect(workerPoolSize(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '8' }))).toBe(17);
    expect(workerPoolSize(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '2', WORKER_DEPLOY_CONCURRENCY: '4' }))).toBe(13);
    expect(workerPoolSize(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '2', WORKER_INTEGRATIONS_CONCURRENCY: '4' }))).toBe(13);
    expect(workerPoolSize(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '2', WORKER_DEPLOY_CONCURRENCY: '4', WORKER_REPOSITORY_CONCURRENCY: '3' }))).toBe(15);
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

  it('refuses an unverified Codex CLI unless WORKER_CODEX_ALLOW_UNVERIFIED_VERSION=true (S1)', async () => {
    const strict = loadWorkerEnv({ ...base, NODE_ENV: 'development' });
    expect(strict.WORKER_CODEX_ALLOW_UNVERIFIED_VERSION).toBe(false);
    const refused = createTransports(strict, { versions: { claude: '2.1.296', codex: '0.155.0' } }).forProvider('openai');
    const request = {
      model: 'gpt-5.6-terra',
      system: 's',
      prompt: 'p',
      outputJsonSchema: {},
      outputSchemaId: 'ceo.delegation' as const,
      provider: 'openai' as const,
      timeoutMs: 1000,
      signal: new AbortController().signal,
    };
    await expect(refused.generate(request)).rejects.toMatchObject({ category: 'policy_violation', retryable: false, message: expect.stringMatching(/0\.155\.0.*only 0\.154\.0 is verified/) });
    const allowed = loadWorkerEnv({ ...base, NODE_ENV: 'development', WORKER_CODEX_ALLOW_UNVERIFIED_VERSION: 'true' });
    expect(allowed.WORKER_CODEX_ALLOW_UNVERIFIED_VERSION).toBe(true);
    expect(() => loadWorkerEnv({ ...base, WORKER_CODEX_ALLOW_UNVERIFIED_VERSION: 'yes' })).toThrow(/WORKER_CODEX_ALLOW_UNVERIFIED_VERSION/);
  });
});

describe('Codex windows at worker start (REAL-1)', () => {
  it('feeds one read to the window sink, and a failed read stores nothing and never throws', async () => {
    const observation = { provider: 'openai' as const, window: 'five_hour' as const, utilization: 0.2, resetsAt: new Date(Date.now() + 3_600_000), status: null, limited: false, limitType: null, source: 'account' as const, observedAt: new Date(), cliVersion: '0.154.0' };
    const seen: unknown[][] = [];
    expect(await readCodexWindowsAtStart({ read: async () => [observation] }, (o) => seen.push(o))).toBe(1);
    expect(seen).toEqual([[observation]]);
    expect(await readCodexWindowsAtStart({ read: async () => null }, (o) => seen.push(o))).toBe(0);
    expect(await readCodexWindowsAtStart({ read: () => Promise.reject(new Error('x')) }, (o) => seen.push(o))).toBe(0);
    expect(seen).toHaveLength(1);
    // CR-11: the worker's shutdown signal reaches the read.
    const shutdown = new AbortController();
    let given: AbortSignal | undefined;
    await readCodexWindowsAtStart({ read: async (signal?: AbortSignal) => ((given = signal), null) }, () => undefined, shutdown.signal);
    expect(given).toBe(shutdown.signal);
  });

  it('gates the reader on the verified Codex version unless WORKER_CODEX_ALLOW_UNVERIFIED_VERSION=true (no spawn when refused)', async () => {
    const warnings: string[] = [];
    const logger = { warn: (_fields: unknown, message: string) => warnings.push(message) } as unknown as Logger;
    const strict = createCodexRateLimitReader(loadWorkerEnv({ ...base, NODE_ENV: 'development', CODEX_CLI_PATH: '/nonexistent/codex' }), { versions: { claude: null, codex: '0.155.0' }, logger });
    expect(await strict.read()).toBeNull();
    expect(warnings).toEqual(['Codex usage windows could not be read; the Usage page shows no new Codex figure']);
  });
});

describe('WORKER_CODEX_IO_DIR (S4)', () => {
  it('refuses a directory inside, equal to or containing the workspace root', () => {
    for (const dir of ['/srv/aico/work', '/srv/aico/work/codex-io', '/srv/aico']) {
      expect(() => loadWorkerEnv({ ...base, NODE_ENV: 'test', WORKER_WORKSPACE_DIR: '/srv/aico/work', WORKER_CODEX_IO_DIR: dir })).toThrow(/outside the workspace directory[\s\S]*WORKER_CODEX_IO_DIR/);
    }
  });

  it('refuses a directory inside the OS temp directory or /tmp', () => {
    expect(codexIoDirProblem('/var/tmp-x/io', '/srv/work', ['/var/tmp-x'])).toMatch(/outside the temporary directory \(\/var\/tmp-x\)/);
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: 'test', WORKER_WORKSPACE_DIR: '/srv/aico/work', WORKER_CODEX_IO_DIR: path.join(tmpdir(), 'codex-io') })).toThrow(/outside the temporary directory/);
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: 'test', WORKER_WORKSPACE_DIR: '/srv/aico/work', WORKER_CODEX_IO_DIR: '/tmp/codex-io' })).toThrow(/outside the temporary directory/);
  });

  it('accepts a sibling of the workspace root, and checks the default only for the cli transport', () => {
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test', WORKER_WORKSPACE_DIR: '/srv/aico/work', WORKER_CODEX_IO_DIR: '/srv/aico/codex-io' }).WORKER_CODEX_IO_DIR).toBe('/srv/aico/codex-io');
    expect(codexIoDirProblem('/srv/aico/work-io', '/srv/aico/work', [])).toBeNull();
    const cli = loadWorkerEnv({ ...base, NODE_ENV: 'development', WORKER_WORKSPACE_DIR: '/srv/aico/work' });
    expect(codexIoDir(cli)).toBe('/srv/aico/codex-io');
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: 'development', WORKER_WORKSPACE_DIR: '/tmp/aico/work' })).toThrow(/temporary directory[\s\S]*WORKER_CODEX_IO_DIR/);
    // The fake transport never runs Codex: a test workspace under /tmp stays allowed.
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: 'test', WORKER_WORKSPACE_DIR: '/tmp/aico/work' })).not.toThrow();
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
    expect(warnings[1]).toMatch(/Codex CLI is 0.155.0; only 0.154.0 is verified, so runs of agents on Codex models are refused/);
    expect(cliVersionWarnings({ claude: '2.1.300', codex: '0.155.0' }, true)).toEqual([
      expect.stringMatching(/Claude CLI is 2.1.300; usage windows were verified/),
      expect.stringMatching(/Codex CLI is 0.155.0; usage windows were verified/),
    ]);
  });

  it('says nothing for the fake transport', () => {
    expect(transportWarning(loadWorkerEnv({ ...base, NODE_ENV: 'test' }))).toBeNull();
  });
});
