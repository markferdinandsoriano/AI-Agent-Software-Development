import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { testCredentialEnv } from '@aico/credentials/testing';
import { TEST_DATABASE_URL } from '@aico/database/testing';

const workerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(path.join(tmpdir(), 'aico-worker-smoke-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function baseEnv(overrides: Record<string, string>): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    NODE_ENV: 'test',
    WORKER_SKIP_DOTENV: '1',
    DATABASE_URL: TEST_DATABASE_URL,
    // A private, empty queue: the smoke run can never claim another test's job.
    WORKER_QUEUE: `smoke-${randomUUID()}`,
    // Phase 6: a private deployments queue and the fake driver's environments directory.
    WORKER_DEPLOY_QUEUE: `smoke-deploy-${randomUUID()}`,
    WORKER_ENV_DIR: path.join(scratch, 'environments'),
    WORKER_CONCURRENCY: '1',
    LOG_LEVEL: 'info',
    // Phase 4: private repository and workspace roots (never the repo's .data).
    WORKER_GIT_REPOS_DIR: path.join(scratch, 'repos'),
    WORKER_WORKSPACE_DIR: path.join(scratch, 'workspaces'),
    ...overrides,
  };
}

/** Runs the bundle until it exits (startup failures exit at once). */
async function runToExit(env: NodeJS.ProcessEnv): Promise<{ code: number | null; stderr: string }> {
  const child = spawn(process.execPath, ['dist/main.js'], { cwd: workerDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
  const [code] = (await once(child, 'exit')) as [number | null];
  clearTimeout(timer);
  return { code, stderr };
}

/** `pnpm build` must produce a bundle that actually starts (bundled CommonJS dependencies can crash an ESM bundle). */
describe('built worker bundle', () => {
  it('starts with node dist/main.js, serves /health and stops cleanly', async () => {
    execFileSync('pnpm', ['exec', 'tsup'], { cwd: workerDir, stdio: 'pipe' });
    const artifacts = path.join(scratch, 'artifacts-test');
    const child = spawn(process.execPath, ['dist/main.js'], {
      cwd: workerDir,
      env: baseEnv({ WORKER_HEALTH_PORT: '0', ARTIFACT_STORE_DIR: artifacts }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    let exited = false;
    child.on('exit', () => (exited = true));
    try {
      const deadline = Date.now() + 15_000;
      let port: number | null = null;
      while (Date.now() < deadline && !exited && port === null) {
        const started = stdout
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as { msg?: string; healthPort?: number })
          .find((entry) => entry.msg === 'Worker started');
        port = started?.healthPort ?? null;
        if (port === null) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(stderr).toBe('');
      expect(port).not.toBeNull();
      expect(stdout).not.toContain('Job processed');
      const status = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.status);
      expect([200, 503]).toContain(status);
    } finally {
      if (!exited) child.kill('SIGTERM');
    }
    const [code] = exited ? [child.exitCode] : ((await once(child, 'exit')) as [number | null]);
    expect(code).toBe(0);
    // REQ-17: the startup probe created the store root, private to this user; Phase 4 roots exist too.
    expect(existsSync(artifacts)).toBe(true);
    expect(existsSync(path.join(scratch, 'workspaces'))).toBe(true);
    expect(statSync(artifacts).mode & 0o777).toBe(0o700);
  });

  it('exits 1 with a clear message when the artifact store root cannot be written (AC-12)', async () => {
    const locked = path.join(scratch, 'locked');
    mkdirSync(locked, { mode: 0o500 });
    try {
      const { code, stderr } = await runToExit(baseEnv({ ARTIFACT_STORE_DIR: path.join(locked, 'artifacts') }));
      expect(code).toBe(1);
      expect(stderr).toMatch(/Artifact store unavailable/);
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  it('exits 1 without starting when the github provider lacks its token, never printing secrets (U-4, AC-16)', async () => {
    const github = await runToExit(baseEnv({ NODE_ENV: 'development', WORKER_GIT_PROVIDER: 'github', GITHUB_OWNER: 'aico-sandbox', WORKER_MODEL_TRANSPORT: 'fake' }));
    expect(github.code).toBe(1);
    expect(github.stderr).toMatch(/GITHUB_TOKEN/);
    const production = await runToExit(baseEnv({ NODE_ENV: 'production', WORKER_SANDBOX_DRIVER: 'fake', WORKER_MODEL_TRANSPORT: 'claude-cli' }));
    expect(production.code).toBe(1);
    expect(production.stderr).toMatch(/WORKER_SANDBOX_DRIVER/);
    const deploy = await runToExit(baseEnv({ NODE_ENV: 'production', WORKER_SANDBOX_DRIVER: 'podman', WORKER_DEPLOY_DRIVER: 'fake', WORKER_MODEL_TRANSPORT: 'claude-cli' }));
    expect(deploy.code).toBe(1);
    expect(deploy.stderr).toMatch(/WORKER_DEPLOY_DRIVER/);
    const ports = await runToExit(baseEnv({ WORKER_ENV_PORT_RANGE: '3990-4010' }));
    expect(ports.code).toBe(1);
    expect(ports.stderr).toMatch(/contains 4000/);
  });

  it('starts the integrations lane with the credential key (MCP SDK and undici resolve as externals), and without it only warns', async () => {
    const started = async (env: NodeJS.ProcessEnv) => {
      const child = spawn(process.execPath, ['dist/main.js'], { cwd: workerDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && child.exitCode === null && !stdout.includes('"Worker started"')) await new Promise((resolve) => setTimeout(resolve, 100));
      child.kill('SIGTERM');
      await once(child, 'exit');
      return { lines: stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>), stderr };
    };
    const withKey = await started(
      baseEnv({ ARTIFACT_STORE_DIR: path.join(scratch, 'artifacts-mcp'), WORKER_INTEGRATIONS_QUEUE: `smoke-int-${randomUUID()}`, ...testCredentialEnv() }),
    );
    expect(withKey.stderr).toBe('');
    const line = withKey.lines.find((entry) => entry.msg === 'Worker started');
    expect(line?.integrationsConcurrency).toBe(2);
    expect(String(line?.integrationsQueue)).toMatch(/^smoke-int-/);
    expect(JSON.stringify(withKey.lines)).not.toContain(testCredentialEnv().INTEGRATION_CREDENTIALS_KEY);
    const withoutKey = await started(baseEnv({ ARTIFACT_STORE_DIR: path.join(scratch, 'artifacts-mcp2') }));
    expect(withoutKey.lines.find((entry) => entry.msg === 'Worker started')?.integrationsQueue).toBeNull();
    expect(withoutKey.lines.filter((entry) => String(entry.msg).startsWith('MCP connections are off'))).toHaveLength(1);
  });

  it('exits 1 in production without the credential key or with the loopback flag, never printing a key (REQ-41, AC-45)', async () => {
    // Phase 7 (S4): the cli transport refuses a Codex I/O directory under /tmp, where the scratch workspaces live.
    const production = {
      NODE_ENV: 'production',
      WORKER_SANDBOX_DRIVER: 'podman',
      WORKER_DEPLOY_DRIVER: 'podman',
      WORKER_MODEL_TRANSPORT: 'claude-cli',
      WEB_ORIGIN: 'https://app.example.com',
      WORKER_CODEX_IO_DIR: '/srv/aico/codex-io',
    };
    const missing = await runToExit(baseEnv(production));
    expect(missing.code).toBe(1);
    expect(missing.stderr).toMatch(/INTEGRATION_CREDENTIALS_KEY is required in production/);
    const loopback = await runToExit(baseEnv({ ...production, ...testCredentialEnv(), WORKER_MCP_ALLOW_LOOPBACK: 'true' }));
    expect(loopback.code).toBe(1);
    expect(loopback.stderr).toMatch(/WORKER_MCP_ALLOW_LOOPBACK/);
    expect(loopback.stderr).not.toContain(testCredentialEnv().INTEGRATION_CREDENTIALS_KEY);
  });

  it('exits 1 when the reserved s3 driver is selected or the root is relative', async () => {
    const s3 = await runToExit(baseEnv({ ARTIFACT_STORE_DRIVER: 's3' }));
    expect(s3.code).toBe(1);
    expect(s3.stderr).toMatch(/s3 is not implemented/);
    const relative = await runToExit(baseEnv({ ARTIFACT_STORE_DIR: 'relative/artifacts' }));
    expect(relative.code).toBe(1);
    expect(relative.stderr).toMatch(/ARTIFACT_STORE_DIR/);
  });
});
