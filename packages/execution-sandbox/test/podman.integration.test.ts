import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_PODMAN_LIMITS, listManagedContainers, PodmanSandboxRunner, preparePodman, sweepManagedContainers } from '../src/podman.ts';
import { AUDIT_COMMAND } from '../src/types.ts';

/**
 * The real podman driver (AC-9, AC-20) against a tiny fixture repository with no dependencies, so `npm ci` needs no
 * registry. Skipped, with a message, where podman is not installed (CI may not have it).
 */
const IMAGE = process.env.WORKER_SANDBOX_IMAGE ?? 'docker.io/library/node:24-alpine';
const podmanAvailable = (() => {
  try {
    execFileSync('podman', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();
/** The image is present, or can be pulled now (offline hosts without it skip, CR-13). */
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
if (!podmanAvailable) console.warn('[execution-sandbox] podman not found: skipping the podman integration tests (AC-9, AC-20).');
else if (!imageAvailable) console.warn(`[execution-sandbox] ${IMAGE} is not present and could not be pulled (offline?): skipping the podman integration tests.`);

const scratch = mkdtempSync(path.join(tmpdir(), 'aico-sandbox-it-'));
/**
 * This test run's own instance label: other Podman users on the host (a running worker, another test run) are never
 * counted, so "no container left" means none of ours.
 */
const INSTANCE = randomBytes(8).toString('hex');
const ourContainers = () => listManagedContainers('podman', INSTANCE);
/** The managed containers whose name carries one of these run ids (any instance, or none). */
const containersOf = async (...runIds: string[]) => (await listManagedContainers()).filter((c) => runIds.some((id) => c.name.includes(id)));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function fixture(scripts: Record<string, string>, files: Record<string, string> = {}): string {
  const dir = path.join(scratch, randomUUID());
  mkdirSync(dir);
  const pkg = { name: 'fixture', version: '1.0.0', private: true, scripts };
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  writeFileSync(
    path.join(dir, 'package-lock.json'),
    JSON.stringify({ name: 'fixture', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'fixture', version: '1.0.0' } } }),
  );
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), content);
  return dir;
}

describe.skipIf(!imageAvailable)('podman sandbox (integration)', () => {
  let runner: PodmanSandboxRunner;
  beforeAll(async () => {
    const prepared = await preparePodman({ image: IMAGE });
    expect(prepared.image).toMatch(/@sha256:[0-9a-f]{64}$/);
    runner = new PodmanSandboxRunner({ image: prepared.image, instanceId: INSTANCE });
  });
  const run = (step: 'install' | 'build' | 'test', workspaceDir: string, timeoutMs = 60_000, signal = new AbortController().signal) =>
    runner.run({ step, workspaceDir, runId: randomUUID(), signal, timeoutMs });

  it('installs from the lockfile, builds and tests; container-written files stay host-owned and deletable', async () => {
    const dir = fixture(
      { build: 'node build.js', test: 'node test.js' },
      {
        'build.js': "require('fs').mkdirSync('dist',{recursive:true});require('fs').writeFileSync('dist/out.txt','built');console.log('uid', process.getuid())",
        'test.js': "console.log('tests ok')",
      },
    );
    expect((await run('install', dir)).status).toBe('passed');
    const build = await run('build', dir);
    expect(build).toMatchObject({ status: 'passed', exitCode: 0 });
    expect(build.log.toString()).toContain('uid 1000');
    expect(statSync(path.join(dir, 'dist', 'out.txt')).uid).toBe(process.getuid?.());
    expect((await run('test', dir)).log.toString()).toContain('tests ok');
    rmSync(dir, { recursive: true });
  });

  it('reports a failing test with its exit code', async () => {
    const dir = fixture({ test: 'node -e "process.exit(3)"' });
    expect(await run('test', dir)).toMatchObject({ status: 'failed', exitCode: 3 });
  });

  it('has no network in build and test', async () => {
    const dir = fixture({ build: 'node net.js' }, {
      'net.js': "fetch('https://registry.npmjs.org/').then(()=>{console.log('ONLINE');process.exit(0)},(e)=>{console.log('OFFLINE',e.cause?.code??e.message);process.exit(7)})",
    });
    const result = await run('build', dir);
    expect(result.log.toString()).toContain('OFFLINE');
    expect(result).toMatchObject({ status: 'failed', exitCode: 7 });
  });

  it('cannot write outside the workspace and /tmp (read-only root)', async () => {
    const dir = fixture({ test: "node -e \"require('fs').writeFileSync('/etc/x','y')\"" });
    const result = await run('test', dir);
    expect(result.status).toBe('failed');
    expect(result.log.toString()).toMatch(/EROFS|read-only|EACCES/);
  });

  it('kills a step that runs too long and leaves no container', async () => {
    const dir = fixture({ test: 'node -e "setTimeout(()=>{},120000)"' });
    const result = await run('test', dir, 3_000);
    expect(result.status).toBe('timed_out');
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect((await ourContainers()).filter((c) => c.name.includes('-test-'))).toEqual([]);
  });

  it('kills the container when the run is aborted', async () => {
    const dir = fixture({ test: 'node -e "setTimeout(()=>{},120000)"' });
    const controller = new AbortController();
    const pending = run('test', dir, 60_000, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    controller.abort();
    expect(await pending).toMatchObject({ status: 'error', aborted: true });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await ourContainers()).toEqual([]);
  });

  it('sweeps leftover containers of this instance only, never another instance’s or unlabelled ones (AC-20, S-L2)', async () => {
    const instance = randomBytes(8).toString('hex');
    const start = (name: string, labels: string[]) =>
      execFileSync('podman', ['run', '-d', '--name', name, '--label', 'aico.managed=1', ...labels.flatMap((l) => ['--label', l]), IMAGE, 'sleep', '300'], { stdio: 'pipe' });
    const stale = randomUUID();
    start(`aico-${stale}-test-stale`, [`aico.run=${stale}`, `aico.instance=${instance}`]);
    start(`aico-${stale}-test-other`, [`aico.run=${stale}`, 'aico.instance=0000000000000000']);
    start(`aico-${stale}-test-unlabelled`, [`aico.run=${stale}`]);
    try {
      const removed = await sweepManagedContainers({ instanceId: instance, isRunning: async () => new Set() });
      expect(removed).toEqual([`aico-${stale}-test-stale`]);
      expect((await containersOf(stale)).map((c) => c.name).sort()).toEqual([`aico-${stale}-test-other`, `aico-${stale}-test-unlabelled`]);
    } finally {
      execFileSync('podman', ['rm', '-f', '--ignore', `aico-${stale}-test-stale`, `aico-${stale}-test-other`, `aico-${stale}-test-unlabelled`], { stdio: 'pipe' });
    }
    expect(await containersOf(stale)).toEqual([]);
  });

  it('kills the containers of one abandoned run of this instance only (QA-1)', async () => {
    const instance = randomBytes(8).toString('hex');
    const start = (name: string, labels: string[]) =>
      execFileSync('podman', ['run', '-d', '--name', name, '--label', 'aico.managed=1', ...labels.flatMap((l) => ['--label', l]), IMAGE, 'sleep', '300'], { stdio: 'pipe' });
    const abandoned = randomUUID();
    const alive = randomUUID();
    start(`aico-${abandoned}-test-mine`, [`aico.run=${abandoned}`, `aico.instance=${instance}`]);
    start(`aico-${alive}-test-alive`, [`aico.run=${alive}`, `aico.instance=${instance}`]);
    start(`aico-${abandoned}-test-other`, [`aico.run=${abandoned}`, 'aico.instance=0000000000000000']);
    try {
      await new PodmanSandboxRunner({ image: IMAGE, instanceId: instance }).killRun(abandoned);
      expect((await containersOf(abandoned, alive)).map((c) => c.name).sort()).toEqual([`aico-${abandoned}-test-other`, `aico-${alive}-test-alive`].sort());
    } finally {
      execFileSync('podman', ['rm', '-f', '--ignore', `aico-${abandoned}-test-mine`, `aico-${alive}-test-alive`, `aico-${abandoned}-test-other`], { stdio: 'pipe' });
    }
    expect(await containersOf(abandoned, alive)).toEqual([]);
  });

  it('asks tools for plain logs: NO_COLOR=1 and FORCE_COLOR=0 (QA-2)', async () => {
    const dir = fixture({ build: 'node -e "console.log(\'colour\', process.env.NO_COLOR, process.env.FORCE_COLOR)"' });
    const result = await run('build', dir);
    expect(result.status).toBe('passed');
    expect(result.log.toString()).toContain('colour 1 0');
    expect(result.log.toString()).not.toContain('\u001b[');
  });

  it('stops a step whose workspace grows past the limit (S-M1 watchdog)', async () => {
    const dir = fixture({ build: 'node fill.js' }, {
      'fill.js': "const fs=require('fs');let i=0;const t=setInterval(()=>{fs.writeFileSync('blob'+(i++)+'.bin',Buffer.alloc(4*1024*1024));if(i>40)clearInterval(t)},50);setTimeout(()=>{},60000)",
    });
    const guarded = new PodmanSandboxRunner({ image: (await preparePodman({ image: IMAGE })).image, instanceId: INSTANCE, maxWorkspaceBytes: 20 * 1024 * 1024, watchdogIntervalMs: 200 });
    const result = await guarded.run({ step: 'build', workspaceDir: dir, runId: randomUUID(), signal: new AbortController().signal, timeoutMs: 30_000 });
    expect(result.status).toBe('error');
    expect(result.summary).toMatch(/^disk_limit/);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await ourContainers()).toEqual([]);
  });

  it('refuses to write a file over the size limit (S-M1 ulimit)', async () => {
    const dir = fixture({ build: "node -e \"require('fs').writeFileSync('big.bin', Buffer.alloc(8*1024*1024))\"" });
    const small = new PodmanSandboxRunner({ image: (await preparePodman({ image: IMAGE })).image, instanceId: INSTANCE, limits: { ...DEFAULT_PODMAN_LIMITS, maxFileBytes: 1024 * 1024 } });
    const result = await small.run({ step: 'build', workspaceDir: dir, runId: randomUUID(), signal: new AbortController().signal, timeoutMs: 30_000 });
    expect(result.status).toBe('failed');
  });

  it('runs npm audit in a manifest-only container with registry network and returns the JSON report (AC-20)', async () => {
    const dir = fixture({});
    // Only manifests in the mount: the container cannot see anything else.
    const result = await runner.audit({ manifestDir: dir, runId: randomUUID(), signal: new AbortController().signal, timeoutMs: 120_000 });
    expect(result.status, result.log.toString().slice(-2000)).toBe('completed');
    const report = JSON.parse(result.report.toString()) as { auditReportVersion?: number; vulnerabilities?: object };
    expect(report.auditReportVersion).toBe(2);
    expect(report.vulnerabilities).toEqual({});
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await ourContainers()).filter((c) => c.name.includes('-audit-'))).toEqual([]);
  });

  it('cannot write into the read-only manifest mount (AC-20)', async () => {
    const dir = fixture({});
    const { buildAuditPodmanArgs } = await import('../src/podman.ts');
    const args = buildAuditPodmanArgs({ manifestDir: dir, runId: randomUUID(), containerName: `aico-it-${randomUUID().slice(0, 8)}`, image: (await preparePodman({ image: IMAGE })).image, timeoutSeconds: 60 });
    // Same container shape, a different command: touching the mount fails.
    const probe = [...args.slice(0, -AUDIT_COMMAND.length), 'sh', '-c', 'touch /audit/x 2>&1; ls /audit'];
    const out = execFileSync('podman', probe, { encoding: 'utf8' });
    expect(out).toMatch(/Read-only file system/);
    expect(out).toContain('package.json');
    expect(out).not.toMatch(/^x$/m);
  });
});
