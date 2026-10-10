import { describe, expect, it } from 'vitest';
import { FakeSandboxRunner } from './fake.ts';
import { limitSandboxConcurrency } from './limit.ts';
import { CappedLog, logTail } from './log.ts';
import { buildAuditPodmanArgs, buildPodmanArgs, podmanEnvironment } from './podman.ts';
import { AUDIT_COMMAND } from './types.ts';
import type { SandboxRunRequest } from './types.ts';

const runId = '01920000-0000-7000-8000-000000000001';
const base = { workspaceDir: '/data/ws/abc', runId, containerName: 'aico-x', image: 'docker.io/library/node@sha256:' + 'a'.repeat(64), timeoutSeconds: 305 };

describe('buildPodmanArgs (AC-8)', () => {
  it('includes every isolation flag; build and test have no network', () => {
    for (const step of ['build', 'lint', 'test'] as const) {
      const args = buildPodmanArgs({ ...base, step });
      const joined = args.join(' ');
      for (const flag of [
        '--rm',
        '--read-only',
        '--tmpfs /tmp:rw,nosuid,nodev,size=512m',
        '--user 1000:1000',
        '--userns=keep-id:uid=1000,gid=1000',
        '--cap-drop=all',
        '--security-opt no-new-privileges',
        '--memory=1g',
        '--memory-swap=1g',
        '--cpus=2',
        '--pids-limit=512',
        '--ulimit fsize=536870912:536870912',
        '--ulimit nofile=4096:4096',
        '--network=none',
        '--timeout 305',
        '--label aico.managed=1',
        `--label aico.run=${runId}`,
        '-v /data/ws/abc:/workspace:rw,nosuid,nodev',
        '-w /workspace',
        '-e HOME=/tmp',
        '-e npm_config_cache=/tmp/.npm',
        '-e NO_COLOR=1',
        '-e FORCE_COLOR=0',
      ]) {
        expect(joined, `${step}: ${flag}`).toContain(flag);
      }
      expect(args.at(-1)).toBe(step === 'test' ? 'test' : step);
      expect(args).not.toContain('--privileged');
      expect(joined).not.toMatch(/--env-host|--env-file|GITHUB_TOKEN|-e [A-Z_]*TOKEN/);
    }
  });

  it('gives install the default network but no package scripts', () => {
    const args = buildPodmanArgs({ ...base, step: 'install' });
    expect(args.join(' ')).not.toContain('--network');
    expect(args.slice(-5)).toEqual(['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund']);
    expect(args.indexOf(base.image)).toBe(args.length - 6);
  });

  it('labels the instance and mounts a warm npm cache read-only with prefer-offline (S-L2, P1)', () => {
    const args = buildPodmanArgs({ ...base, step: 'install', instanceId: 'abcdef0123456789', npmCache: { hostDir: '/cache/abc', readOnly: true } }).join(' ');
    expect(args).toContain('--label aico.instance=abcdef0123456789');
    expect(args).toContain('-v /cache/abc:/npm-cache:ro,nosuid,nodev,noexec');
    expect(args).toContain('-e npm_config_cache=/npm-cache');
    expect(args).toContain('-e npm_config_prefer_offline=true');
    expect(args).not.toContain('/tmp/.npm');
    const warming = buildPodmanArgs({ ...base, step: 'install', npmCache: { hostDir: '/cache/abc', readOnly: false } }).join(' ');
    expect(warming).toContain('/npm-cache:rw,nosuid,nodev,noexec');
    expect(warming).not.toContain('prefer_offline');
    expect(() => buildPodmanArgs({ ...base, step: 'test', instanceId: 'x --privileged' })).toThrow(/instance id/);
  });

  it('refuses a non-uuid run id and a workspace that could inject mount options', () => {
    expect(() => buildPodmanArgs({ ...base, step: 'test', runId: 'x --privileged' })).toThrow(/uuid/);
    expect(() => buildPodmanArgs({ ...base, step: 'test', workspaceDir: '/a:/etc' })).toThrow(/absolute path/);
    expect(() => buildPodmanArgs({ ...base, step: 'test', workspaceDir: 'relative' })).toThrow(/absolute path/);
  });

  it('passes podman only the variables it needs', () => {
    expect(Object.keys(podmanEnvironment({ PATH: '/bin', HOME: '/h', GITHUB_TOKEN: 'secret', DATABASE_URL: 'x', XDG_RUNTIME_DIR: '/run' })).sort()).toEqual([
      'HOME',
      'PATH',
      'XDG_RUNTIME_DIR',
    ]);
  });
});

describe('CappedLog', () => {
  it('keeps everything under the cap', () => {
    const log = new CappedLog(1024);
    log.write('hello ');
    log.write(Buffer.from('world'));
    expect(log.toBuffer().toString()).toBe('hello world');
    expect(log.truncated).toBe(false);
  });

  it('keeps head and tail with a marker and never exceeds the cap', () => {
    const log = new CappedLog(4096);
    log.write('HEAD-START');
    for (let i = 0; i < 2000; i++) log.write(`line ${i} ${'é'.repeat(10)}\n`);
    log.write('TAIL-END');
    const out = log.toBuffer();
    expect(out.length).toBeLessThanOrEqual(4096);
    expect(out.toString()).toMatch(/^HEAD-START/);
    expect(out.toString()).toMatch(/TAIL-END$/);
    expect(out.toString()).toMatch(/log truncated: \d+ bytes omitted/);
    expect(log.truncated).toBe(true);
  });

  it('takes a tail on a character boundary', () => {
    expect(logTail(Buffer.from('aé'), 1)).toBe('');
    expect(logTail(Buffer.from('abcdef'), 3)).toBe('def');
  });
});

const request = (overrides: Partial<SandboxRunRequest> = {}): SandboxRunRequest => ({
  step: 'test',
  workspaceDir: '/w',
  runId,
  signal: new AbortController().signal,
  timeoutMs: 1000,
  ...overrides,
});

describe('FakeSandboxRunner', () => {
  it('holds a gated step until its gate opens or the step aborts, and records killed runs (tests, QA-1)', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const fake = new FakeSandboxRunner({ gate: (r) => (r.step === 'test' ? gate : undefined) });
    let settled = false;
    const held = fake.run(request()).then((r) => {
      settled = true;
      return r;
    });
    expect(await fake.run(request({ step: 'build' }))).toMatchObject({ status: 'passed' });
    expect(settled).toBe(false);
    open();
    expect(await held).toMatchObject({ status: 'passed', aborted: false });
    const controller = new AbortController();
    const stopped = new FakeSandboxRunner({ gate: () => new Promise(() => undefined) }).run(request({ signal: controller.signal }));
    controller.abort();
    expect(await stopped).toMatchObject({ status: 'error', aborted: true });
    const limited = limitSandboxConcurrency(fake, 1);
    await limited.killRun?.(runId);
    expect(fake.killed).toEqual([runId]);
  });

  it('passes by default and follows a script', async () => {
    expect((await new FakeSandboxRunner().run(request())).status).toBe('passed');
    const fake = new FakeSandboxRunner({ respond: (r) => (r.step === 'test' ? { status: 'failed', exitCode: 2, log: 'boom' } : { status: 'passed' }) });
    const failed = await fake.run(request());
    expect(failed).toMatchObject({ status: 'failed', exitCode: 2, aborted: false });
    expect(failed.log.toString()).toBe('boom');
  });

  it('stops on abort', async () => {
    const controller = new AbortController();
    const pending = new FakeSandboxRunner({ delayMs: 10_000 }).run(request({ signal: controller.signal }));
    controller.abort();
    expect(await pending).toMatchObject({ status: 'error', aborted: true });
  });

  it('is refused in production', () => {
    expect(() => new FakeSandboxRunner({ nodeEnv: 'production' })).toThrow(/refused in production/);
  });
});

describe('limitSandboxConcurrency (P3, CR-2, CR-7)', () => {
  it('never queues a step whose run is already stopped', async () => {
    const inner = new FakeSandboxRunner();
    const limited = limitSandboxConcurrency(inner, 1);
    const controller = new AbortController();
    controller.abort();
    expect(await limited.run(request({ signal: controller.signal }))).toMatchObject({ status: 'error', aborted: true });
    expect(limited.waiting).toBe(0);
    expect(inner.requests).toHaveLength(0);
  });

  it('gives up waiting for a slot at the step limit, as an infrastructure error', async () => {
    const limited = limitSandboxConcurrency(new FakeSandboxRunner({ delayMs: 500 }), 1);
    const busy = limited.run(request({ timeoutMs: 10_000 }));
    const started = Date.now();
    expect(await limited.run(request({ timeoutMs: 50 }))).toMatchObject({ status: 'error', aborted: false });
    expect(Date.now() - started).toBeLessThan(400);
    expect(limited.waiting).toBe(0);
    await busy;
  });

  it('serves merge-lease holders first and gives a granted step only its remaining time', async () => {
    const inner = new FakeSandboxRunner({ delayMs: 60 });
    const limited = limitSandboxConcurrency(inner, 1);
    const order: string[] = [];
    const go = (name: string, priority: 'high' | 'normal', timeoutMs = 10_000) =>
      limited.run(request({ priority, timeoutMs, runId: runId })).then((r) => {
        order.push(name);
        return r;
      });
    const first = go('first', 'normal');
    const normal = go('normal', 'normal');
    const high = go('high', 'high');
    expect(limited.waiting).toBe(2);
    const late = go('late', 'normal', 30);
    await Promise.all([first, normal, high]);
    expect(order.filter((name) => name !== 'late')).toEqual(['first', 'high', 'normal']);
    // Waiting out the whole limit for a slot is infrastructure, not the agent's timeout (CR-2).
    expect(await late).toMatchObject({ status: 'error', aborted: false, summary: expect.stringMatching(/No sandbox was free/) });
    expect(inner.requests).toHaveLength(3);
    expect(inner.requests[1]!.timeoutMs).toBeLessThan(10_000);
  });

  it('runs at most n steps at once and drops an aborted waiter', async () => {
    const limited = limitSandboxConcurrency(new FakeSandboxRunner({ delayMs: 50 }), 1);
    const controller = new AbortController();
    const first = limited.run(request());
    const second = limited.run(request({ signal: controller.signal }));
    expect(limited.active).toBe(1);
    controller.abort();
    expect(await second).toMatchObject({ aborted: true });
    expect((await first).status).toBe('passed');
    expect(limited.active).toBe(0);
  });
});

describe('Phase 5 sandbox steps (REQ-23, REQ-26, AC-18, AC-20)', () => {
  it('runs lint as npm run lint with no network and every isolation flag', () => {
    const args = buildPodmanArgs({ ...base, step: 'lint' });
    expect(args.slice(-3)).toEqual(['npm', 'run', 'lint']);
    expect(args).toContain('--network=none');
    for (const flag of ['--read-only', '--cap-drop=all', 'no-new-privileges', '--pids-limit=512', '--user']) expect(args).toContain(flag);
  });

  it('runs the audit with the default network, a read-only manifest-only mount, no workspace and no extra environment', () => {
    const args = buildAuditPodmanArgs({ manifestDir: '/data/scratch/manifests', runId, containerName: 'aico-x-audit', image: base.image, timeoutSeconds: 125, instanceId: 'abcdef0123456789' });
    const joined = args.join(' ');
    expect(joined).not.toContain('--network');
    const mounts = args.flatMap((arg, i) => (arg === '-v' ? [args[i + 1]] : []));
    expect(mounts).toEqual(['/data/scratch/manifests:/audit:ro,nosuid,nodev,noexec']);
    expect(joined).not.toContain('/workspace');
    const env = args.flatMap((arg, i) => (arg === '-e' ? [args[i + 1]!.split('=')[0]] : []));
    expect(env).toEqual(['HOME', 'npm_config_cache', 'npm_config_logs_dir', 'npm_config_update_notifier', 'npm_config_ignore_scripts', 'NO_COLOR']);
    for (const flag of ['--rm', '--read-only', '--cap-drop=all', '--userns=keep-id:uid=1000,gid=1000', '--memory=1g', '--pids-limit=512', '--pull=never', '--label aico.managed=1', `--label aico.run=${runId}`, '--label aico.instance=abcdef0123456789']) {
      expect(joined).toContain(flag);
    }
    expect(args.slice(-AUDIT_COMMAND.length)).toEqual([...AUDIT_COMMAND]);
    expect(AUDIT_COMMAND).toEqual(['npm', 'audit', '--json', '--package-lock-only', '--ignore-scripts', '--fetch-retries=1', '--fetch-timeout=10000']);
    expect(joined).not.toMatch(/TOKEN|--env-host|--privileged/);
    expect(() => buildAuditPodmanArgs({ manifestDir: '/a:/etc', runId, containerName: 'x', image: base.image, timeoutSeconds: 1 })).toThrow(/absolute path/);
  });

  it('the fake audit records the mounted files and scripts clean, failing and erroring reports', async () => {
    const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const dir = mkdtempSync(path.join(tmpdir(), 'aico-fake-audit-'));
    writeFileSync(path.join(dir, 'package.json'), '{}');
    mkdirSync(path.join(dir, 'api'));
    writeFileSync(path.join(dir, 'api', 'package.json'), '{}');
    const fake = new FakeSandboxRunner({ audit: (_r, i) => (i === 0 ? { status: 'completed' } : { status: 'error' }) });
    const ok = await fake.audit({ manifestDir: dir, runId, signal: new AbortController().signal, timeoutMs: 1000 });
    expect(ok.status).toBe('completed');
    expect(JSON.parse(ok.report.toString())).toMatchObject({ vulnerabilities: {} });
    expect(fake.audits[0]!.files).toEqual(['api/package.json', 'package.json']);
    expect((await fake.audit({ manifestDir: dir, runId, signal: new AbortController().signal, timeoutMs: 1000 })).status).toBe('error');
    const limited = limitSandboxConcurrency(new FakeSandboxRunner(), 1);
    expect((await limited.audit({ manifestDir: dir, runId, signal: new AbortController().signal, timeoutMs: 1000 })).status).toBe('completed');
  });
});
