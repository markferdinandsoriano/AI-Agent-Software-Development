import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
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
const skip = !podmanAvailable || process.env.AICO_SKIP_REGISTRY_TESTS === '1';
if (skip) console.warn('[git-provider] podman or registry access unavailable: skipping the template sandbox test (AC-21).');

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
});
