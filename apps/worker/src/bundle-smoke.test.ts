import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL } from '@aico/database/testing';

const workerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** `pnpm build` must produce a bundle that actually starts (bundled CommonJS dependencies can crash an ESM bundle). */
describe('built worker bundle', () => {
  it('starts with node dist/main.js, serves /health and stops cleanly', async () => {
    execFileSync('pnpm', ['exec', 'tsup'], { cwd: workerDir, stdio: 'pipe' });
    const child = spawn(process.execPath, ['dist/main.js'], {
      cwd: workerDir,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'test',
        WORKER_SKIP_DOTENV: '1',
        DATABASE_URL: TEST_DATABASE_URL,
        // A private, empty queue: the smoke run can never claim another test's job.
        WORKER_QUEUE: `smoke-${randomUUID()}`,
        WORKER_CONCURRENCY: '1',
        WORKER_HEALTH_PORT: '0',
        LOG_LEVEL: 'info',
      },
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
  });
});
