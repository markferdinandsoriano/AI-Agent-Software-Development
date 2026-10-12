import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
  it('installs, builds, lints and tests as committed; lint fails on eval even with an inline disable (AC-18, AC-21)', async () => {
    const { image } = await preparePodman({ image: process.env.WORKER_SANDBOX_IMAGE ?? 'docker.io/library/node:24-alpine' });
    const runner = new PodmanSandboxRunner({ image });
    const dir = path.join(scratch, 'project');
    cpSync(templateDir(), dir, { recursive: true });
    const run = (step: 'install' | 'build' | 'lint' | 'test') =>
      runner.run({ step, workspaceDir: dir, runId: randomUUID(), signal: new AbortController().signal, timeoutMs: 300_000 });
    for (const step of ['install', 'build', 'lint', 'test'] as const) {
      const result = await run(step);
      expect(result.status, `${step}:\n${result.log.toString().slice(-4000)}`).toBe('passed');
    }
    // The Vitest JSON reporter leaves the results the QA review reads.
    expect(existsSync(path.join(dir, '.aico', 'test-results.json'))).toBe(true);
    writeFileSync(path.join(dir, 'api', 'src', 'evil.ts'), 'export function run(code: string) {\n  return eval(code);\n}\n');
    const evil = await run('lint');
    expect(evil.status).toBe('failed');
    expect(evil.log.toString()).toMatch(/eval/);
    writeFileSync(path.join(dir, 'api', 'src', 'evil.ts'), '/* eslint-disable */\nexport function run(code: string) {\n  return eval(code);\n}\n');
    expect((await run('lint')).status).toBe('failed');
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
