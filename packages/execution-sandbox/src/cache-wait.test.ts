import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PodmanSandboxRunner, simulateCacheWarmup } from './podman.ts';

/** CR-7: an install waiting for another install to warm the shared npm cache respects its signal and step limit. */
describe('npm cache warm-up wait', () => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'aico-cache-wait-'));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const setup = () => {
    const workspace = mkdtempSync(path.join(scratch, 'ws-'));
    const lock = '{"lockfileVersion":3}';
    writeFileSync(path.join(workspace, 'package-lock.json'), lock);
    const cacheRoot = mkdtempSync(path.join(scratch, 'cache-'));
    const cacheDir = path.join(cacheRoot, createHash('sha256').update(lock).digest('hex'));
    const release = simulateCacheWarmup(cacheDir, new Promise(() => undefined));
    // podmanPath points nowhere: the step must end before any container would start.
    const runner = new PodmanSandboxRunner({ image: 'unused', npmCacheRoot: cacheRoot, podmanPath: '/nonexistent/podman' });
    return { workspace, runner, release };
  };

  it('stops waiting when the run is cancelled', async () => {
    const { workspace, runner, release } = setup();
    const controller = new AbortController();
    const pending = runner.run({ step: 'install', workspaceDir: workspace, runId: randomUUID(), signal: controller.signal, timeoutMs: 60_000 });
    setTimeout(() => controller.abort(), 20);
    expect(await pending).toMatchObject({ status: 'error', aborted: true });
    release();
  });

  it('stops waiting at the step limit, as an infrastructure error', async () => {
    const { workspace, runner, release } = setup();
    const started = Date.now();
    const result = await runner.run({ step: 'install', workspaceDir: workspace, runId: randomUUID(), signal: new AbortController().signal, timeoutMs: 50 });
    expect(result).toMatchObject({ status: 'error', aborted: false, summary: expect.stringMatching(/package cache was not ready/) });
    expect(Date.now() - started).toBeLessThan(1_000);
    release();
  });
});
