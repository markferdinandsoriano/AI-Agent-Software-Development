import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  APP_LIMITS,
  buildImageArgs,
  edgeConfigHash,
  edgePublishNetworkFor,
  edgeRunArgs,
  GATEWAY_LIMITS,
  generateContainerfile,
  networkCreateArgs,
  podContainerArgs,
  podCreateArgs,
  probeRunArgs,
  publishNetworkCreateArgs,
  smokeRunArgs,
} from './deploy-args.ts';
import { FakeDeploymentRunner } from './deploy-fake.ts';
import { parseProbeLines, PodmanDeploymentRunner, probeFromHost, readSmokeResults } from './deploy-podman.ts';
import { type DeployDiagnostic, deployScriptsDir } from './deploy-types.ts';
import { assembleImageContext, buildManifest } from './image-context.ts';
import { canBindLoopback, parsePortRange, PLATFORM_PORTS, portRangeProblem } from './ports.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'aico-sandbox-it-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ENV = '01920000-0000-7000-8000-00000000e001';
const DEP = '01920000-0000-7000-8000-00000000d001';
const REL = '01920000-0000-7000-8000-00000000a001';
const RUN = '01920000-0000-7000-8000-00000000f001';
const PROJECT = '01920000-0000-7000-8000-00000000b001';
const INSTANCE = 'abcdef0123456789';
const BASE = `docker.io/library/node@sha256:${'e'.repeat(64)}`;
const IMAGE = `sha256:${'c'.repeat(64)}`;
const HOST = `${'0123456789abcdef'.repeat(2)}-staging.localhost`;
const HASH = 'f'.repeat(64);
const edgeInput = { environmentId: ENV, environment: 'production' as const, port: 20901, image: BASE, edgeScript: '/opt/aico/edge.mjs', runDir: '/data/env/x', instanceId: INSTANCE, configHash: HASH };

/** Every `-e` value of an argv. */
const envOf = (args: string[]) => args.flatMap((a, i) => (args[i - 1] === '-e' ? [a.split('=')[0]] : []));
const mountsOf = (args: string[]) => args.flatMap((a, i) => (args[i - 1] === '-v' ? [a] : []));
const networksOf = (args: string[]) => args.flatMap((a, i) => (args[i - 1] === '--network' ? [a] : []));

function expectHardened(args: string[], limits: { memory: string; cpus: string; pidsLimit: number }) {
  for (const flag of ['--read-only', '--cap-drop=all', `--pids-limit=${limits.pidsLimit}`, `--memory=${limits.memory}`, `--cpus=${limits.cpus}`]) expect(args).toContain(flag);
  expect(args).toContain('/tmp:rw,size=64m,nosuid,nodev,noexec');
  expect(args[args.indexOf('--user') + 1]).toBe('1000:1000');
  expect(args[args.indexOf('--security-opt') + 1]).toBe('no-new-privileges');
  expect(args).toContain('nofile=4096:4096');
  expect(args).toContain('max-size=1m');
  expect(args.some((a) => a.startsWith('aico.managed'))).toBe(false);
}

describe('deployment argv (REQ-37, REQ-38, AC-18)', () => {
  it('hardens the edge, publishes 127.0.0.1 only, attaches both networks and mounts only its script and run directory read-only', () => {
    const args = edgeRunArgs(edgeInput);
    expectHardened(args, GATEWAY_LIMITS);
    expect(args[args.indexOf('-p') + 1]).toBe('127.0.0.1:20901:8080');
    expect(args.filter((a) => a === '-p')).toHaveLength(1);
    // S6-7: published from this instance's own bridge, which no sandbox container ever joins (not the default network).
    expect(networksOf(args)).toEqual([`aico-env-${ENV}`, edgePublishNetworkFor(INSTANCE)]);
    expect(networksOf(args)).not.toContain('podman');
    // F3: node is not PID 1 (a stop takes milliseconds, not the stop timeout).
    expect(args).toContain('--init');
    // S6-6: the configuration it was started with, to recreate it when that changes.
    expect(args).toContain(`aico.edge-config=${HASH}`);
    expect(mountsOf(args)).toEqual(['/opt/aico/edge.mjs:/aico/edge.mjs:ro,nosuid,nodev', '/data/env/x:/aico/run:ro,nosuid,nodev,noexec']);
    expect(envOf(args)).toEqual(['PORT', 'NODE_ENV', 'AICO_ENVIRONMENT', 'AICO_RELEASE']);
    expect(args).toContain('--restart=on-failure:3');
    expect(args).toEqual(expect.arrayContaining(['aico.env=' + ENV, 'aico.instance=' + INSTANCE]));
    expect(() => edgeRunArgs({ ...edgeInput, port: 80 })).toThrow();
    expect(() => edgeRunArgs({ ...edgeInput, configHash: 'x' })).toThrow();
  });

  it('publishes edges from a per-instance bridge network, and hashes everything the edge reads at start (S6-6, S6-7)', () => {
    expect(edgePublishNetworkFor(INSTANCE)).toBe(`aico-edge-publish-${INSTANCE}`);
    const create = publishNetworkCreateArgs({ instanceId: INSTANCE });
    expect(create).not.toContain('--internal');
    expect(create).toEqual(expect.arrayContaining([`aico.instance=${INSTANCE}`, edgePublishNetworkFor(INSTANCE)]));
    const base = { config: { cookieNames: ['aico_session'], hostname: HOST, port: 20901 }, publishNetwork: edgePublishNetworkFor(INSTANCE), hostIp: '127.0.0.1', image: BASE, edgeScriptSha256: 'a'.repeat(64) };
    const hash = edgeConfigHash(base);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(edgeConfigHash({ ...base })).toBe(hash);
    for (const changed of [
      { ...base, config: { ...base.config, cookieNames: ['aico_session', 'other'] } },
      { ...base, config: { ...base.config, hostname: `x${HOST.slice(1)}` } },
      { ...base, config: { ...base.config, port: 20902 } },
      { ...base, publishNetwork: 'podman' },
      { ...base, hostIp: '0.0.0.0' },
      { ...base, image: `docker.io/library/node@sha256:${'d'.repeat(64)}` },
      { ...base, edgeScriptSha256: 'b'.repeat(64) },
    ]) {
      expect(edgeConfigHash(changed)).not.toBe(hash);
    }
  });

  it('runs app and gateway in the pod on the internal network only, with exactly the four environment variables and no mounts or ports', () => {
    const pod = podCreateArgs({ deploymentId: DEP, environmentId: ENV, releaseId: REL, instanceId: INSTANCE });
    expect(pod.slice(0, 4)).toEqual(['pod', 'create', '--name', `aico-${DEP}`]);
    expect(networksOf(pod)).toEqual([`aico-env-${ENV}`]);
    for (const role of ['app', 'gateway'] as const) {
      const args = podContainerArgs({ role, deploymentId: DEP, environmentId: ENV, environment: 'staging', releaseId: REL, releaseTag: 'v0.1.0-rc.1', imageId: IMAGE, instanceId: INSTANCE });
      expectHardened(args, role === 'app' ? APP_LIMITS : GATEWAY_LIMITS);
      expect(args).not.toContain('-p');
      expect(mountsOf(args)).toEqual([]);
      expect(networksOf(args)).toEqual([]);
      expect(envOf(args)).toEqual(['PORT', 'NODE_ENV', 'AICO_ENVIRONMENT', 'AICO_RELEASE']);
      expect(args).toContain(IMAGE);
      expect(args.slice(-2)).toEqual(['node', role === 'app' ? '/app/api/dist/server.js' : '/aico/gateway.mjs']);
      expect(args).toContain('--init');
      expect(args).toEqual(expect.arrayContaining([`aico.env=${ENV}`, `aico.deployment=${DEP}`, `aico.release=${REL}`, `aico.instance=${INSTANCE}`]));
    }
    expect(() => podContainerArgs({ role: 'app', deploymentId: DEP, environmentId: ENV, environment: 'staging', releaseId: REL, releaseTag: 'x', imageId: 'localhost/aico/x:1', instanceId: INSTANCE })).toThrow(/image id/);
  });

  it('probes and smoke-tests on the internal network only; smoke mounts the workspace read-only with .aico writable', () => {
    const probe = probeRunArgs({ containerName: 'p', environmentId: ENV, deploymentId: DEP, address: '10.89.0.2:8080', mode: 'health', totalMs: 60_000, image: BASE, instanceId: INSTANCE, runId: RUN });
    expectHardenedLoose(probe);
    expect(networksOf(probe)).toEqual([`aico-env-${ENV}`]);
    expect(mountsOf(probe)).toEqual([]);
    expect(probe).not.toContain('-p');
    // Run-scoped (A-7): swept with its run.
    expect(probe).toEqual(expect.arrayContaining(['aico.managed=1', `aico.run=${RUN}`]));
    const smoke = smokeRunArgs({ containerName: 's', environmentId: ENV, deploymentId: DEP, address: '10.89.0.2:8080', workspaceDir: '/w/rel/x', resultsDir: '/w/rel/x-results', timeoutSeconds: 300, image: BASE, instanceId: INSTANCE, runId: RUN });
    expectHardenedLoose(smoke);
    expect(networksOf(smoke)).toEqual([`aico-env-${ENV}`]);
    expect(mountsOf(smoke)).toEqual(['/w/rel/x:/workspace:ro,nosuid,nodev', '/w/rel/x-results:/workspace/.aico:rw,nosuid,nodev,noexec']);
    // S6-1: the build sandbox's limits, including its largest file (RLIMIT_FSIZE) and its /tmp.
    expect(smoke).toContain(`fsize=${512 * 1024 * 1024}:${512 * 1024 * 1024}`);
    expect(smoke).toContain('/tmp:rw,size=512m,nosuid,nodev,noexec');
    expect(smoke).toEqual(expect.arrayContaining(['--memory=1g', '--cpus=2', '--pids-limit=512']));
    const capped = smokeRunArgs({ containerName: 's', environmentId: ENV, deploymentId: DEP, address: '10.89.0.2:8080', workspaceDir: '/w', resultsDir: '/r', timeoutSeconds: 1, image: BASE, instanceId: INSTANCE, runId: RUN, maxFileBytes: 1024 * 1024 });
    expect(capped).toContain(`fsize=${1024 * 1024}:${1024 * 1024}`);
    expect(smoke).toContain('SMOKE_BASE_URL=http://10.89.0.2:8080');
    expect(smoke.slice(-3)).toEqual(['npm', 'run', 'smoke']);
    expect(() => smokeRunArgs({ containerName: 's', environmentId: ENV, deploymentId: DEP, address: 'evil.example:80', workspaceDir: '/w', resultsDir: '/r', timeoutSeconds: 1, image: BASE, instanceId: INSTANCE, runId: RUN })).toThrow();
  });

  it('creates an --internal network for the environment', () => {
    expect(networkCreateArgs({ environmentId: ENV, instanceId: INSTANCE })).toEqual(['network', 'create', '--internal', '--label', `aico.env=${ENV}`, '--label', `aico.instance=${INSTANCE}`, `aico-env-${ENV}`]);
  });

  it('parses probe lines and ignores anything else', () => {
    expect(parseProbeLines('{"probe":"health","ok":true}\nnoise\n{"probe":"index","ok":false,"detail":"GET / answered 500"}\n{"probe":"evil","ok":true}')).toEqual([
      { probe: 'health', ok: true, detail: '' },
      { probe: 'index', ok: false, detail: 'GET / answered 500' },
    ]);
  });
});

function expectHardenedLoose(args: string[]) {
  for (const flag of ['--read-only', '--cap-drop=all', 'no-new-privileges', 'nofile=4096:4096', 'max-size=1m']) expect(args).toContain(flag);
  expect(args[args.indexOf('--user') + 1]).toBe('1000:1000');
}

describe('the release image (REQ-31, AC-16)', () => {
  it('generates a COPY-only Containerfile from the pinned image, and a no-network never-pull build', () => {
    const file = generateContainerfile({ baseImage: BASE, revision: 'a'.repeat(40), version: '0.1.0-rc.1', projectId: PROJECT });
    const instructions = file.split('\n').filter(Boolean).map((line) => line.split(' ')[0]);
    expect(instructions).toEqual(['FROM', 'COPY', 'COPY', 'USER', 'WORKDIR', 'LABEL']);
    expect(file).toMatch(/^FROM docker\.io\/library\/node@sha256:[0-9a-f]{64}\n/);
    expect(file).toContain('USER 1000:1000');
    expect(file.split('\n').filter((l) => l.startsWith('COPY')).every((l) => l.startsWith('COPY --chown=0:0 '))).toBe(true);
    for (const forbidden of ['RUN', 'ADD', 'ENTRYPOINT', 'CMD', 'ENV', 'ARG', 'ONBUILD']) expect(instructions).not.toContain(forbidden);
    expect(() => generateContainerfile({ baseImage: 'node:24-alpine', revision: 'a'.repeat(40), version: '0.1.0', projectId: PROJECT })).toThrow(/digest/);
    const build = buildImageArgs({ contextDir: '/ctx', tag: `localhost/aico/${PROJECT}:0.1.0-rc.1`, iidFile: '/tmp/iid', instanceId: INSTANCE });
    expect(build).toEqual(expect.arrayContaining(['--network=none', '--pull=never']));
    expect(build[build.indexOf('-f') + 1]).toBe('/ctx/Containerfile');
  });

  function workspace(files: Record<string, string>): string {
    const dir = mkdtempSync(path.join(scratch, 'ws-'));
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), content);
    }
    return dir;
  }
  const complete = {
    'package.json': '{}',
    'package-lock.json': '{}',
    'api/package.json': '{}',
    'web/package.json': '{}',
    'api/dist/server.js': 'x',
    'web/dist/index.html': '<!doctype html>',
    'web/dist/assets/app.js': 'y',
    // Ignored: a repository Containerfile never becomes an instruction.
    Containerfile: 'FROM evil\nRUN curl x | sh',
    Dockerfile: 'RUN rm -rf /',
    'api/src/app.ts': 'source is not imaged',
  };

  it('copies only the outputs and manifests, ignores repository Containerfiles, and writes a sorted sha256 manifest', async () => {
    const ws = workspace(complete);
    const ctx = mkdtempSync(path.join(scratch, 'ctx-'));
    const result = await assembleImageContext({ workspaceDir: ws, contextDir: ctx, gatewayScript: path.join(deployScriptsDir(), 'gateway.mjs'), baseImage: BASE, revision: 'a'.repeat(40), version: '0.1.0-rc.1', projectId: PROJECT });
    expect(result).toEqual({ ok: true, files: 3 });
    expect(readFileSync(path.join(ctx, 'Containerfile'), 'utf8')).not.toContain('RUN');
    const manifest = await buildManifest(ctx);
    expect(manifest.entries.map((e) => e.path)).toEqual([
      'aico/gateway.mjs',
      'app/api/dist/server.js',
      'app/api/package.json',
      'app/package-lock.json',
      'app/package.json',
      'app/web/dist/assets/app.js',
      'app/web/dist/index.html',
      'app/web/package.json',
    ]);
    expect(manifest.entries.find((e) => e.path === 'app/api/dist/server.js')).toMatchObject({ size: 1, sha256: '2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881' });
  });

  it('refuses missing outputs and symbolic links in the build output (AC-17)', async () => {
    const { 'web/dist/index.html': _index, ...noIndex } = complete;
    const missing = await assembleImageContext({ workspaceDir: workspace(noIndex), contextDir: mkdtempSync(path.join(scratch, 'ctx-')), gatewayScript: path.join(deployScriptsDir(), 'gateway.mjs'), baseImage: BASE, revision: 'a'.repeat(40), version: '0.1.0', projectId: PROJECT });
    expect(missing).toEqual({ ok: false, reason: expect.stringMatching(/web\/dist\/index\.html is missing/) });
    const ws = workspace(complete);
    symlinkSync('/etc/passwd', path.join(ws, 'web/dist/leak.txt'));
    const linked = await assembleImageContext({ workspaceDir: ws, contextDir: mkdtempSync(path.join(scratch, 'ctx-')), gatewayScript: path.join(deployScriptsDir(), 'gateway.mjs'), baseImage: BASE, revision: 'a'.repeat(40), version: '0.1.0', projectId: PROJECT });
    expect(linked).toEqual({ ok: false, reason: expect.stringMatching(/symbolic link/) });
  });
});

describe('environment ports (REQ-39, AC-19)', () => {
  it('parses and validates ranges against the platform ports and the ephemeral range', () => {
    const forbidden = [...PLATFORM_PORTS.map((port) => ({ port, name: 'platform' })), { port: 20003, name: 'WORKER_HEALTH_PORT' }];
    expect(parsePortRange('20000-20999')).toEqual({ from: 20000, to: 20999 });
    expect(parsePortRange('20999-20000')).toBeNull();
    expect(parsePortRange('abc')).toBeNull();
    expect(portRangeProblem({ from: 3990, to: 4010 }, forbidden)).toBe('contains 4000 (platform)');
    expect(portRangeProblem({ from: 32000, to: 33000 }, forbidden)).toMatch(/1024-32767/);
    expect(portRangeProblem({ from: 20000, to: 20005 }, forbidden)).toBe('contains 20003 (WORKER_HEALTH_PORT)');
    expect(portRangeProblem({ from: 20900, to: 20999 }, forbidden)).toBeNull();
  });

  it('reports a port held by a listener as not bindable', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
    const port = (server.address() as net.AddressInfo).port;
    expect(await canBindLoopback(port)).toBe(false);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await canBindLoopback(port)).toBe(true);
  });
});

describe('smoke results and host probes (S6-5, S6-2)', () => {
  it('reads smoke-results.json only as a small regular file: never through a symbolic link, a FIFO or past the cap', async () => {
    const dir = mkdtempSync(path.join(scratch, 'results-'));
    expect(await readSmokeResults(dir, 1024)).toBeNull();
    writeFileSync(path.join(dir, 'smoke-results.json'), '{"ok":true}');
    expect((await readSmokeResults(dir, 1024))?.toString()).toBe('{"ok":true}');
    expect(await readSmokeResults(dir, 4)).toBeNull();
    const secret = path.join(scratch, 'host-secret.txt');
    writeFileSync(secret, 'host secret');
    rmSync(path.join(dir, 'smoke-results.json'));
    symlinkSync(secret, path.join(dir, 'smoke-results.json'));
    expect(await readSmokeResults(dir, 1024)).toBeNull();
    rmSync(path.join(dir, 'smoke-results.json'));
    execFileSync('mkfifo', [path.join(dir, 'smoke-results.json')]);
    expect(await readSmokeResults(dir, 1024)).toBeNull();
    rmSync(path.join(dir, 'smoke-results.json'));
    mkdirSync(path.join(dir, 'smoke-results.json'));
    expect(await readSmokeResults(dir, 1024)).toBeNull();
  });

  it('probes through the edge with the environment hostname as Host, never the loopback address', async () => {
    const hosts: string[] = [];
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
    const port = (server.address() as net.AddressInfo).port;
    server.close();
    const http = await import('node:http');
    const edge = http.createServer((req, res) => {
      hosts.push(req.headers.host ?? '');
      if (req.headers.host !== `${HOST}:${port}`) {
        res.writeHead(421);
        return res.end();
      }
      if (req.url === '/api/health') {
        res.setHeader('content-type', 'application/json');
        return res.end('{"status":"ok"}');
      }
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html>');
    });
    await new Promise<void>((resolve) => edge.listen({ port, host: '127.0.0.1' }, resolve));
    try {
      expect((await probeFromHost({ port, hostname: HOST }, 'health', 3_000)).ok).toBe(true);
      expect((await probeFromHost({ port, hostname: HOST }, 'platform', 3_000)).ok).toBe(true);
      expect(new Set(hosts)).toEqual(new Set([`${HOST}:${port}`]));
    } finally {
      await new Promise((resolve) => edge.close(resolve));
    }
  });
});

describe('FakeDeploymentRunner (REQ-125)', () => {
  it('simulates images, environments, pods and upstreams, and fails health or smoke on request', async () => {
    const fake = new FakeDeploymentRunner();
    const built = await fake.buildImage({ contextDir: '/c', tag: 't', runId: RUN, signal: new AbortController().signal, timeoutMs: 1000 });
    expect(built.status).toBe('built');
    const imageId = built.status === 'built' ? built.imageId : '';
    expect(await fake.ensureEnvironment({ environmentId: ENV, port: 20901, hostname: HOST, upstream: null })).toEqual({ status: 'ok', recreated: { network: true, edge: true } });
    const pod = await fake.startPod({ deploymentId: DEP, environmentId: ENV, environment: 'staging', imageId, releaseId: REL, releaseTag: 'v0.1.0-rc.1' });
    expect(pod.podName).toBe(`aico-${DEP}`);
    expect((await fake.probe({ environmentId: ENV, address: pod.address, mode: 'health', timeoutMs: 1, signal: new AbortController().signal, deploymentId: DEP })).ok).toBe(true);
    expect((await fake.probeEdge({ port: 20901, hostname: HOST, mode: 'health', timeoutMs: 1 })).ok).toBe(false);
    await fake.switchUpstream({ environmentId: ENV, address: pod.address });
    expect((await fake.probeEdge({ port: 20901, hostname: HOST, mode: 'health', timeoutMs: 1 })).ok).toBe(true);
    // A wrong hostname is refused like the real edge does (S6-2); a stopped edge answers nothing (F6).
    expect((await fake.probeEdge({ port: 20901, hostname: 'other-staging.localhost', mode: 'health', timeoutMs: 1 })).ok).toBe(false);
    await fake.stopEdge(ENV);
    expect(fake.environments.get(ENV)?.edgeRunning).toBe(false);
    expect((await fake.probeEdge({ port: 20901, hostname: HOST, mode: 'health', timeoutMs: 1 })).ok).toBe(false);
    expect(await fake.ensureEnvironment({ environmentId: ENV, port: 20901, hostname: HOST, upstream: pod.address })).toEqual({ status: 'ok', recreated: { network: false, edge: false } });
    expect((await fake.probeEdge({ port: 20901, hostname: HOST, mode: 'health', timeoutMs: 1 })).ok).toBe(true);
    fake.mode = 'smoke_fail';
    const results = mkdtempSync(path.join(scratch, 'smoke-'));
    const smoke = await fake.runSmoke({ environmentId: ENV, deploymentId: DEP, address: pod.address, workspaceDir: '/w', resultsDir: results, runId: RUN, timeoutMs: 1, signal: new AbortController().signal });
    expect(smoke.status).toBe('failed');
    expect(JSON.parse(readFileSync(path.join(results, 'smoke-results.json'), 'utf8')).numFailedTests).toBe(1);
    const busy = new FakeDeploymentRunner({ portsInUse: new Set([20902]) });
    expect(await busy.ensureEnvironment({ environmentId: ENV, port: 20902, hostname: HOST, upstream: null })).toEqual({ status: 'port_in_use' });
    expect(() => new FakeDeploymentRunner({ nodeEnv: 'production' })).toThrow(/refused in production/);
    await fake.removeImage(imageId);
    await expect(fake.startPod({ deploymentId: DEP, environmentId: ENV, environment: 'staging', imageId, releaseId: REL, releaseTag: 'x' })).rejects.toThrow(/release_image_missing/);
  });
});

describe('podman failures stay out of user-visible text (CR-3)', () => {
  /** A podman that fails as podman itself does (exit 125), naming a host path. */
  const failingPodman = path.join(scratch, 'podman-fails');
  writeFileSync(failingPodman, '#!/bin/sh\necho "Error: statfs /srv/secret-host-path/aico: no such file or directory" >&2\nexit 125\n', { mode: 0o755 });
  const runnerWith = (diagnostics: DeployDiagnostic[]) =>
    new PodmanDeploymentRunner({ image: BASE, instanceId: INSTANCE, envRoot: path.join(scratch, 'env-cr3'), scriptsDir: deployScriptsDir(), cookieNames: ['aico_session'], podmanPath: failingPodman, onDiagnostic: (d) => diagnostics.push(d) });

  it('ensureEnvironment answers a fixed message; the command line and stderr go to the diagnostics sink only', async () => {
    const diagnostics: DeployDiagnostic[] = [];
    const result = await runnerWith(diagnostics).ensureEnvironment({ environmentId: ENV, port: 20950, hostname: HOST, upstream: null });
    expect(result).toEqual({ status: 'error', message: 'The environment edge could not start' });
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ operation: 'ensure_environment', environmentId: ENV });
    // execFile's message names the binary and its argv; stderr names the host path.
    expect(diagnostics[0]!.detail).toContain('secret-host-path');
    expect(diagnostics[0]!.detail).toContain(failingPodman);
    expect(diagnostics[0]!.detail).toContain('network create');
  });

  it('a podman exit 125 in a build, probe or smoke run leaves a fixed log line, never podman\'s output', async () => {
    const diagnostics: DeployDiagnostic[] = [];
    const runner = runnerWith(diagnostics);
    const signal = new AbortController().signal;
    const build = await runner.buildImage({ contextDir: scratch, tag: `localhost/aico/${PROJECT}:0.1.0-rc.1`, runId: RUN, signal, timeoutMs: 10_000 });
    const probe = await runner.probe({ environmentId: ENV, address: '10.89.0.2:8080', mode: 'health', timeoutMs: 1_000, signal, deploymentId: DEP, runId: RUN });
    const resultsDir = mkdtempSync(path.join(scratch, 'smoke-'));
    const smoke = await runner.runSmoke({ environmentId: ENV, deploymentId: DEP, address: '10.89.0.2:8080', workspaceDir: scratch, resultsDir, timeoutMs: 5_000, signal, runId: RUN });
    expect(build).toMatchObject({ status: 'error' });
    expect(probe).toMatchObject({ ok: false, infrastructure: true });
    expect(smoke).toMatchObject({ status: 'error', exitCode: 125, logTruncated: false });
    for (const log of [build.log.toString(), probe.log, smoke.log.toString()]) {
      expect(log).toMatch(/^podman could not run the (image build|probe container|smoke container) \(exit 125\); the details are in the worker log\.\n$/);
      expect(log).not.toContain('secret-host-path');
    }
    expect(diagnostics.map((d) => d.operation)).toEqual(['build_image', 'probe', 'smoke']);
    for (const d of diagnostics) expect(d.detail).toContain('secret-host-path');
  });
});
