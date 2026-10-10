import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PodmanSandboxRunner, preparePodman } from '@aico/execution-sandbox';
import { templateDir } from '../src/template.ts';

/**
 * AC-21: the project template passes install (with its lockfile), build and test as committed, in the real sandbox.
 * Needs podman and the npm registry; skipped with a message without podman, or with AICO_SKIP_REGISTRY_TESTS=1.
 */
const podmanAvailable = (() => {
  try {
    execFileSync('podman', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();
const IMAGE = process.env.WORKER_SANDBOX_IMAGE ?? 'docker.io/library/node:24-alpine';
/** Present, or pullable now; an offline host without the image skips (CR-13). */
const imageAvailable =
  podmanAvailable &&
  (() => {
    try {
      execFileSync('podman', ['image', 'exists', IMAGE], { stdio: 'pipe' });
      return true;
    } catch {
      try {
        execFileSync('podman', ['pull', '--quiet', IMAGE], { stdio: 'pipe', timeout: 120_000 });
        return true;
      } catch {
        return false;
      }
    }
  })();
const skip = !imageAvailable || process.env.AICO_SKIP_REGISTRY_TESTS === '1';
if (skip) console.warn('[git-provider] podman, the sandbox image or registry access unavailable: skipping the template sandbox tests (AC-21).');

const scratch = mkdtempSync(path.join(tmpdir(), 'aico-template-it-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.skipIf(skip)('project template in the sandbox (AC-21)', () => {
  it('installs, builds and tests as committed', async () => {
    const { image } = await preparePodman({ image: process.env.WORKER_SANDBOX_IMAGE ?? 'docker.io/library/node:24-alpine' });
    const runner = new PodmanSandboxRunner({ image });
    const dir = path.join(scratch, 'project');
    cpSync(templateDir(), dir, { recursive: true });
    for (const step of ['install', 'build', 'test'] as const) {
      const result = await runner.run({ step, workspaceDir: dir, runId: randomUUID(), signal: new AbortController().signal, timeoutMs: 300_000 });
      expect(result.status, `${step}:\n${result.log.toString().slice(-4000)}`).toBe('passed');
    }
  }, 900_000);

  it('warms the npm cache once per lockfile, then installs from it read-only (P1)', async () => {
    const { image } = await preparePodman({ image: process.env.WORKER_SANDBOX_IMAGE ?? 'docker.io/library/node:24-alpine' });
    const npmCacheRoot = path.join(scratch, 'npm-cache');
    const runner = new PodmanSandboxRunner({ image, npmCacheRoot });
    const install = async (name: string) => {
      const dir = path.join(scratch, name);
      cpSync(templateDir(), dir, { recursive: true });
      const result = await runner.run({ step: 'install', workspaceDir: dir, runId: randomUUID(), signal: new AbortController().signal, timeoutMs: 300_000 });
      expect(result.status, result.log.toString().slice(-3000)).toBe('passed');
      return { dir, ms: result.durationMs };
    };
    const cold = await install('cold');
    const [hash] = readdirSync(npmCacheRoot);
    expect(existsSync(path.join(npmCacheRoot, hash!, '.aico-warm'))).toBe(true);
    const warm = await install('warm');
    for (const step of ['build', 'test'] as const) {
      const result = await runner.run({ step, workspaceDir: warm.dir, runId: randomUUID(), signal: new AbortController().signal, timeoutMs: 300_000 });
      expect(result.status, `${step}: ${result.log.toString().slice(-3000)}`).toBe('passed');
    }
    console.info(`[P1] template npm ci: cold ${cold.ms} ms (warming the cache), warm ${warm.ms} ms (read-only cache, prefer-offline)`);
  }, 900_000);
});
