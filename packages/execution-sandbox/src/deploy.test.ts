import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  APP_LIMITS,
  buildImageArgs,
  edgeRunArgs,
  GATEWAY_LIMITS,
  generateContainerfile,
  networkCreateArgs,
  podContainerArgs,
  podCreateArgs,
  probeRunArgs,
  smokeRunArgs,
} from './deploy-args.ts';
import { FakeDeploymentRunner } from './deploy-fake.ts';
import { parseProbeLines } from './deploy-podman.ts';
import { deployScriptsDir } from './deploy-types.ts';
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
    const args = edgeRunArgs({ environmentId: ENV, environment: 'production', port: 20901, image: BASE, edgeScript: '/opt/aico/edge.mjs', runDir: '/data/env/x', instanceId: INSTANCE });
    expectHardened(args, GATEWAY_LIMITS);
    expect(args[args.indexOf('-p') + 1]).toBe('127.0.0.1:20901:8080');
    expect(args.filter((a) => a === '-p')).toHaveLength(1);
    expect(networksOf(args)).toEqual([`aico-env-${ENV}`, 'podman']);
    expect(mountsOf(args)).toEqual(['/opt/aico/edge.mjs:/aico/edge.mjs:ro,nosuid,nodev', '/data/env/x:/aico/run:ro,nosuid,nodev,noexec']);
    expect(envOf(args)).toEqual(['PORT', 'NODE_ENV', 'AICO_ENVIRONMENT', 'AICO_RELEASE']);
    expect(args).toContain('--restart=on-failure:3');
    expect(args).toEqual(expect.arrayContaining(['aico.env=' + ENV, 'aico.instance=' + INSTANCE]));
    expect(() => edgeRunArgs({ environmentId: ENV, environment: 'staging', port: 80, image: BASE, edgeScript: '/a', runDir: '/b', instanceId: INSTANCE })).toThrow();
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

describe('FakeDeploymentRunner (REQ-125)', () => {
  it('simulates images, environments, pods and upstreams, and fails health or smoke on request', async () => {
    const fake = new FakeDeploymentRunner();
    const built = await fake.buildImage({ contextDir: '/c', tag: 't', runId: RUN, signal: new AbortController().signal, timeoutMs: 1000 });
    expect(built.status).toBe('built');
    const imageId = built.status === 'built' ? built.imageId : '';
    expect(await fake.ensureEnvironment({ environmentId: ENV, port: 20901, upstream: null })).toEqual({ status: 'ok', recreated: { network: true, edge: true } });
    const pod = await fake.startPod({ deploymentId: DEP, environmentId: ENV, environment: 'staging', imageId, releaseId: REL, releaseTag: 'v0.1.0-rc.1' });
    expect(pod.podName).toBe(`aico-${DEP}`);
    expect((await fake.probe({ environmentId: ENV, address: pod.address, mode: 'health', timeoutMs: 1, signal: new AbortController().signal, deploymentId: DEP })).ok).toBe(true);
    expect((await fake.probeEdge({ port: 20901, mode: 'health', timeoutMs: 1 })).ok).toBe(false);
    await fake.switchUpstream({ environmentId: ENV, address: pod.address });
    expect((await fake.probeEdge({ port: 20901, mode: 'health', timeoutMs: 1 })).ok).toBe(true);
    fake.mode = 'smoke_fail';
    const results = mkdtempSync(path.join(scratch, 'smoke-'));
    const smoke = await fake.runSmoke({ environmentId: ENV, deploymentId: DEP, address: pod.address, workspaceDir: '/w', resultsDir: results, runId: RUN, timeoutMs: 1, signal: new AbortController().signal });
    expect(smoke.status).toBe('failed');
    expect(JSON.parse(readFileSync(path.join(results, 'smoke-results.json'), 'utf8')).numFailedTests).toBe(1);
    const busy = new FakeDeploymentRunner({ portsInUse: new Set([20902]) });
    expect(await busy.ensureEnvironment({ environmentId: ENV, port: 20902, upstream: null })).toEqual({ status: 'port_in_use' });
    expect(() => new FakeDeploymentRunner({ nodeEnv: 'production' })).toThrow(/refused in production/);
    await fake.removeImage(imageId);
    await expect(fake.startPod({ deploymentId: DEP, environmentId: ENV, environment: 'staging', imageId, releaseId: REL, releaseTag: 'x' })).rejects.toThrow(/release_image_missing/);
  });
});
