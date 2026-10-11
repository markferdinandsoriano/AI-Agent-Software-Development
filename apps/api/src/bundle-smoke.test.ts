import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL } from '@aico/database/testing';

const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  server.close();
  if (!address || typeof address === 'string') throw new Error('no port');
  return address.port;
}

/** `pnpm build` must produce a bundle that actually starts (a bundled CommonJS dependency once crashed it). */
describe('built API bundle', () => {
  it('starts with node dist/server.js, answers /health and shuts down cleanly', async () => {
    execFileSync('pnpm', ['exec', 'tsup'], { cwd: apiDir, stdio: 'pipe' });
    const port = await freePort();
    const child = spawn(process.execPath, ['dist/server.js'], {
      cwd: apiDir,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'test',
        DATABASE_URL: TEST_DATABASE_URL,
        WEB_ORIGIN: 'http://localhost:4000',
        API_PORT: String(port),
        LOG_LEVEL: 'silent',
        ARTIFACT_STORE_DIR: path.join(mkdtempSync(path.join(tmpdir(), 'aico-api-smoke-')), 'artifacts-test'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    let exited = false;
    child.on('exit', () => (exited = true));
    try {
      let status = 0;
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && !exited) {
        status = await fetch(`http://127.0.0.1:${port}/api/v1/health`).then((r) => r.status, () => 0);
        if (status === 200) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(stderr).toBe('');
      expect(status).toBe(200);
    } finally {
      if (!exited) child.kill('SIGTERM');
    }
    const [code] = exited ? [child.exitCode] : ((await once(child, 'exit')) as [number | null]);
    expect(code).toBe(0);
  });

  it('refuses to start with the reserved s3 artifact store driver or a relative root', async () => {
    for (const overrides of [{ ARTIFACT_STORE_DRIVER: 's3' }, { ARTIFACT_STORE_DIR: 'relative/artifacts' }]) {
      const child = spawn(process.execPath, ['dist/server.js'], {
        cwd: apiDir,
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'test',
          DATABASE_URL: TEST_DATABASE_URL,
          WEB_ORIGIN: 'http://localhost:4000',
          API_PORT: String(await freePort()),
          LOG_LEVEL: 'silent',
          ...overrides,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
      const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
      const [code] = (await once(child, 'exit')) as [number | null];
      clearTimeout(timer);
      expect(code).toBe(1);
      expect(stderr).toMatch(/ARTIFACT_STORE_(DRIVER|DIR)/);
    }
  });
});
