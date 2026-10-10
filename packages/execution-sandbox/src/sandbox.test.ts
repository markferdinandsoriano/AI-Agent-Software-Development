import { describe, expect, it } from 'vitest';
import { FakeSandboxRunner } from './fake.ts';
import { limitSandboxConcurrency } from './limit.ts';
import { CappedLog, logTail } from './log.ts';
import { buildPodmanArgs, podmanEnvironment } from './podman.ts';
import type { SandboxRunRequest } from './types.ts';

const runId = '01920000-0000-7000-8000-000000000001';
const base = { workspaceDir: '/data/ws/abc', runId, containerName: 'aico-x', image: 'docker.io/library/node@sha256:' + 'a'.repeat(64), timeoutSeconds: 305 };

describe('buildPodmanArgs (AC-8)', () => {
  it('includes every isolation flag; build and test have no network', () => {
    for (const step of ['build', 'test'] as const) {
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
        '--network=none',
        '--timeout 305',
        '--label aico.managed=1',
        `--label aico.run=${runId}`,
        '-v /data/ws/abc:/workspace:rw',
        '-w /workspace',
        '-e HOME=/tmp',
        '-e npm_config_cache=/tmp/.npm',
      ]) {
        expect(joined, `${step}: ${flag}`).toContain(flag);
      }
      expect(args.at(-1)).toBe(step === 'build' ? 'build' : 'test');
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

describe('limitSandboxConcurrency', () => {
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
