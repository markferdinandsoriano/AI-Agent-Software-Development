import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PodmanDeploymentRunner } from '../src/deploy-podman.ts';
import { deployScriptsDir } from '../src/deploy-types.ts';
import { assembleImageContext, buildManifest } from '../src/image-context.ts';
import { PodmanSandboxRunner, preparePodman } from '../src/podman.ts';

/**
 * The real rootless Podman deployment runtime (REQ-126, AC-16, AC-24): a COPY-only image, a hardened pod behind the
 * edge on 127.0.0.1, no egress, no host loopback, isolated environments, cookie stripping, switch and rollback, and a
 * stopped pod started again. A private port range (20900–20999) and this run's own instance id: nothing of another
 * environment or test run is ever touched, and every container, pod, network and image created is removed.
 */
const execFileAsync = promisify(execFile);
const IMAGE = process.env.WORKER_SANDBOX_IMAGE ?? 'docker.io/library/node:24-alpine';
const available = (() => {
  try {
    execFileSync('podman', ['--version'], { stdio: 'pipe' });
    execFileSync('podman', ['image', 'exists', IMAGE], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();
if (!available) console.warn(`[execution-sandbox] podman or ${IMAGE} is not available: skipping the deployment integration tests (AC-24).`);

const INSTANCE = randomBytes(8).toString('hex');
const scratch = mkdtempSync(path.join(tmpdir(), 'aico-sandbox-it-'));
const PORT_A = 20900 + Math.floor(Math.random() * 40);
const PORT_B = PORT_A + 50;
const ENV_A = randomUUID();
const ENV_B = randomUUID();
const PROJECT = randomUUID();
let runner: PodmanDeploymentRunner;
let baseImage = '';
let imageId = '';
let manifest: Awaited<ReturnType<typeof buildManifest>>;

const SERVER = `import http from 'node:http';
import net from 'node:net';
const connect = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port, timeout: 3000 });
  socket.on('connect', () => { socket.destroy(); resolve('connected'); });
  socket.on('timeout', () => { socket.destroy(); resolve('timeout'); });
  socket.on('error', (e) => resolve(e.code ?? 'error'));
});
http.createServer(async (req, res) => {
  if (req.url === '/health') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ status: 'ok' })); }
  if (req.url === '/release') return res.end(process.env.AICO_RELEASE ?? '');
  if (req.url === '/cookie') return res.end(req.headers.cookie ?? '(none)');
  if (req.url?.startsWith('/connect/')) { const [host, port] = req.url.slice(9).split(':'); return res.end(await connect(host, Number(port))); }
  res.end('ok');
}).listen(Number(process.env.PORT), '127.0.0.1');
`;

function podman(args: string[]): string {
  return execFileSync('podman', args, { stdio: 'pipe' }).toString('utf8').trim();
}

/** The environment's own hostname (S6-2): what the edge serves, and the only Host it accepts. */
const hostOf = (environmentId: string, name = 'staging') => `${environmentId.replace(/-/g, '')}-${name}.localhost`;
const HOST_A = hostOf(ENV_A);
const HOST_B = hostOf(ENV_B, 'production');
const hostByPort = new Map<number, string>([
  [PORT_A, HOST_A],
  [PORT_B, HOST_B],
]);

/** A request to 127.0.0.1:<port> carrying `Host: <environment hostname>:<port>` (or `host` when given). */
function viaEdge(port: number, p: string, headers: Record<string, string> = {}, host?: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, headers: { host: host ?? `${hostByPort.get(port)}:${port}`, ...headers }, agent: false, timeout: 15_000 }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

beforeAll(async () => {
  if (!available) return;
  baseImage = (await preparePodman({ image: IMAGE })).image;
  runner = new PodmanDeploymentRunner({
    image: baseImage,
    instanceId: INSTANCE,
    envRoot: path.join(scratch, 'env'),
    scriptsDir: deployScriptsDir(),
    cookieNames: ['aico_session'],
  });
  // A release workspace with a dependency-free API and a static web app (no npm install needed).
  const ws = path.join(scratch, 'ws');
  for (const [file, content] of Object.entries({
    'package.json': '{"name":"p","private":true,"workspaces":["api","web"]}',
    'package-lock.json': '{"lockfileVersion":3}',
    'api/package.json': '{"name":"api","type":"module"}',
    'web/package.json': '{"name":"web"}',
    'api/dist/server.js': SERVER,
    'web/dist/index.html': '<!doctype html><title>Released</title>',
  })) {
    mkdirSync(path.dirname(path.join(ws, file)), { recursive: true });
    writeFileSync(path.join(ws, file), content);
  }
  const context = path.join(scratch, 'ctx');
  const assembled = await assembleImageContext({ workspaceDir: ws, contextDir: context, gatewayScript: path.join(deployScriptsDir(), 'gateway.mjs'), baseImage, revision: 'a'.repeat(40), version: '0.1.0-rc.1', projectId: PROJECT });
  expect(assembled.ok).toBe(true);
  manifest = await buildManifest(context);
  const built = await runner.buildImage({ contextDir: context, tag: `localhost/aico/${INSTANCE}-test:0.1.0-rc.1`, runId: randomUUID(), signal: new AbortController().signal, timeoutMs: 120_000 });
  expect(built.status, built.status !== 'built' ? built.log.toString() : '').toBe('built');
  imageId = built.status === 'built' ? built.imageId : '';
}, 300_000);

afterAll(async () => {
  if (available) {
    await runner.removeAll();
    const filter = `label=aico.instance=${INSTANCE}`;
    expect(podman(['ps', '-a', '-q', '--filter', filter])).toBe('');
    expect(podman(['pod', 'ps', '-q', '--filter', filter])).toBe('');
    expect(podman(['network', 'ls', '-q', '--filter', filter])).toBe('');
    expect(podman(['images', '-q', '--filter', filter])).toBe('');
  }
  rmSync(scratch, { recursive: true, force: true });
}, 120_000);

describe.skipIf(!available)('podman deployment runtime (integration, AC-16, AC-24)', () => {
  it('builds a COPY-only image that runs as uid 1000, whose files match the manifest', async () => {
    expect(imageId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(await runner.imageExists(imageId)).toBe(true);
    expect(podman(['image', 'inspect', '--format', '{{.Config.User}}', imageId])).toBe('1000:1000');
    const server = manifest.entries.find((e) => e.path === 'app/api/dist/server.js');
    const inImage = podman(['run', '--rm', '--network=none', '--read-only', '--pull=never', '--label', `aico.instance=${INSTANCE}`, imageId, 'node', '-e', "process.stdout.write(require('node:crypto').createHash('sha256').update(require('node:fs').readFileSync('/app/api/dist/server.js')).digest('hex'))"]);
    expect(inImage).toBe(server?.sha256);
    expect(server?.sha256).toBe(createHash('sha256').update(SERVER).digest('hex'));
  });

  it('serves a hardened pod through the edge on 127.0.0.1 only, with no egress, no host loopback and no route to another environment', async () => {
    expect(await runner.ensureEnvironment({ environmentId: ENV_A, port: PORT_A, hostname: HOST_A, upstream: null })).toMatchObject({ status: 'ok' });
    expect((await viaEdge(PORT_A, '/')).status).toBe(503);
    // S6-7: the edge publishes from this instance's own bridge, never the default network sandbox containers use.
    const edgeNetworks = Object.keys(JSON.parse(podman(['container', 'inspect', '--format', '{{json .NetworkSettings.Networks}}', `aico-edge-${ENV_A}`])) as Record<string, unknown>);
    expect(edgeNetworks.sort()).toEqual([`aico-edge-publish-${INSTANCE}`, `aico-env-${ENV_A}`].sort());
    const pod = await runner.startPod({ deploymentId: randomUUID(), environmentId: ENV_A, environment: 'staging', imageId, releaseId: randomUUID(), releaseTag: 'v0.1.0-rc.1' });
    const signal = new AbortController().signal;
    const health = await runner.probe({ environmentId: ENV_A, address: pod.address, mode: 'health', timeoutMs: 60_000, signal, deploymentId: pod.podName.slice(5) });
    expect(health.ok, health.log).toBe(true);
    expect((await runner.probe({ environmentId: ENV_A, address: pod.address, mode: 'platform', timeoutMs: 10_000, signal, deploymentId: pod.podName.slice(5) })).ok).toBe(true);
    await runner.switchUpstream({ environmentId: ENV_A, address: pod.address });
    expect((await runner.probeEdge({ port: PORT_A, hostname: HOST_A, mode: 'platform', timeoutMs: 10_000 })).ok).toBe(true);
    expect((await viaEdge(PORT_A, '/api/release')).text).toBe('v0.1.0-rc.1');
    // S6-2, S6-12: any other Host (the loopback address, plain localhost, another environment, a rebinding name) is refused.
    for (const host of [`127.0.0.1:${PORT_A}`, `localhost:${PORT_A}`, `${HOST_B}:${PORT_A}`, `attacker.example:${PORT_A}`]) {
      const refused = await viaEdge(PORT_A, '/api/release', {}, host);
      expect(refused.status, host).toBe(421);
      expect(refused.text).not.toContain('v0.1.0');
    }
    expect((await runner.probeEdge({ port: PORT_A, hostname: HOST_B, mode: 'health', timeoutMs: 2_000 })).ok).toBe(false);
    // Cookie isolation through the edge (REQ-41).
    expect((await viaEdge(PORT_A, '/api/cookie', { cookie: 'aico_session=secret; theme=dark' })).text).toBe('theme=dark');

    // Hardening inside the app container (AC-24.1), with a minimal init as PID 1 in front of node (F3).
    expect(podman(['exec', `${pod.podName}-app`, 'cat', '/proc/1/cmdline'])).toMatch(/init|catatonit/);
    expect(podman(['exec', `${pod.podName}-gw`, 'cat', '/proc/1/cmdline'])).toMatch(/init|catatonit/);
    expect(podman(['exec', `aico-edge-${ENV_A}`, 'cat', '/proc/1/cmdline'])).toMatch(/init|catatonit/);
    const status = podman(['exec', `${pod.podName}-app`, 'cat', '/proc/self/status']);
    expect(status).toMatch(/^Uid:\s+1000\s/m);
    expect(status).toMatch(/^CapEff:\s+0+$/m);
    expect(() => podman(['exec', `${pod.podName}-app`, 'touch', '/x'])).toThrow();

    // No egress and no host services (AC-24.2): a host listener on 127.0.0.1 is unreachable.
    const listener = net.createServer((socket) => socket.end());
    const hostPort = PORT_A + 25;
    await new Promise<void>((resolve) => listener.listen({ port: hostPort, host: '127.0.0.1' }, resolve));
    try {
      for (const target of ['1.1.1.1:443', `host.containers.internal:${hostPort}`, `10.88.0.1:${hostPort}`]) {
        expect((await viaEdge(PORT_A, `/api/connect/${target}`)).text, target).not.toBe('connected');
      }
    } finally {
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    }

    // The edge answers on loopback only (AC-24.3).
    const external = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
    if (external) {
      const reached = await new Promise<boolean>((resolve) => {
        const socket = net.connect({ host: external, port: PORT_A, timeout: 3000 }, () => {
          socket.destroy();
          resolve(true);
        });
        socket.on('error', () => resolve(false));
        socket.on('timeout', () => {
          socket.destroy();
          resolve(false);
        });
      });
      expect(reached).toBe(false);
    }

    // A second environment's app is unreachable from the first (AC-24.4).
    expect(await runner.ensureEnvironment({ environmentId: ENV_B, port: PORT_B, hostname: HOST_B, upstream: null })).toMatchObject({ status: 'ok' });
    const other = await runner.startPod({ deploymentId: randomUUID(), environmentId: ENV_B, environment: 'production', imageId, releaseId: randomUUID(), releaseTag: 'v0.1.0-rc.1' });
    expect((await viaEdge(PORT_A, `/api/connect/${other.address}`)).text).not.toBe('connected');
    await runner.removePod(other.podName);
  }, 240_000);

  it('switches and rolls back the served release, and serves again after the pod is stopped and started (AC-24.5, AC-24.6)', async () => {
    const owned = await runner.listOwned();
    const first = owned.pods.find((p) => p.environmentId === ENV_A);
    expect(first).toBeDefined();
    const second = await runner.startPod({ deploymentId: randomUUID(), environmentId: ENV_A, environment: 'staging', imageId, releaseId: randomUUID(), releaseTag: 'v0.1.0-rc.2' });
    expect((await runner.probe({ environmentId: ENV_A, address: second.address, mode: 'health', timeoutMs: 60_000, signal: new AbortController().signal, deploymentId: second.podName.slice(5) })).ok).toBe(true);
    await runner.switchUpstream({ environmentId: ENV_A, address: second.address });
    expect((await viaEdge(PORT_A, '/api/release')).text).toBe('v0.1.0-rc.2');
    const firstAddress = (await runner.startExistingPod(first?.name ?? '', ENV_A)).address;
    await runner.switchUpstream({ environmentId: ENV_A, address: firstAddress });
    expect((await viaEdge(PORT_A, '/api/release')).text).toBe('v0.1.0-rc.1');
    // podman stop, then start again (what reconcile does after a reboot).
    // Stop empties the upstream (the edge answers 503) and stops the pod.
    await runner.switchUpstream({ environmentId: ENV_A, address: null });
    // F3: with an init in front of node, the pod stops at once instead of after the stop timeout.
    const stopStarted = Date.now();
    await runner.stopPod(first?.name ?? '');
    expect(Date.now() - stopStarted).toBeLessThan(1_000);
    expect(await runner.podState(first?.name ?? '')).toBe('stopped');
    expect((await viaEdge(PORT_A, '/api/release')).status).toBe(503);
    const again = await runner.startExistingPod(first?.name ?? '', ENV_A);
    await runner.switchUpstream({ environmentId: ENV_A, address: again.address });
    expect((await runner.probeEdge({ port: PORT_A, hostname: HOST_A, mode: 'health', timeoutMs: 60_000 })).ok).toBe(true);
    expect((await viaEdge(PORT_A, '/api/release')).text).toBe('v0.1.0-rc.1');
    // A dead edge is recreated on the same port (A-18).
    podman(['rm', '-f', `aico-edge-${ENV_A}`]);
    expect((await runner.inspectEdge(ENV_A)).exists).toBe(false);
    expect(await runner.ensureEnvironment({ environmentId: ENV_A, port: PORT_A, hostname: HOST_A, upstream: again.address })).toEqual({ status: 'ok', recreated: { network: false, edge: true } });
    expect((await runner.probeEdge({ port: PORT_A, hostname: HOST_A, mode: 'health', timeoutMs: 30_000 })).ok).toBe(true);
    // The upstream file is world-readable and holds only the address.
    expect(readFileSync(path.join(scratch, 'env', ENV_A, 'upstream'), 'utf8').trim()).toBe(again.address);
    await execFileAsync('true');
  }, 240_000);

  it('stops the edge of a stopped environment and starts it again on the same port (F6)', async () => {
    const before = await runner.inspectEdge(ENV_A);
    expect(before).toMatchObject({ exists: true, running: true, port: PORT_A });
    const started = Date.now();
    await runner.stopEdge(ENV_A);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(await runner.inspectEdge(ENV_A)).toMatchObject({ exists: true, running: false, port: PORT_A });
    await expect(viaEdge(PORT_A, '/api/release')).rejects.toThrow();
    const upstream = readFileSync(path.join(scratch, 'env', ENV_A, 'upstream'), 'utf8').trim() || null;
    // Started again, not recreated: same container, same configuration, same port.
    expect(await runner.ensureEnvironment({ environmentId: ENV_A, port: PORT_A, hostname: HOST_A, upstream })).toEqual({ status: 'ok', recreated: { network: false, edge: false } });
    expect(await runner.inspectEdge(ENV_A)).toMatchObject({ exists: true, running: true, port: PORT_A, configHash: before.configHash });
    expect((await runner.probeEdge({ port: PORT_A, hostname: HOST_A, mode: 'health', timeoutMs: 30_000 })).ok).toBe(true);
  }, 120_000);

  it('recreates an edge whose configuration changed (cookie names), on the same port (S6-6)', async () => {
    const before = await runner.inspectEdge(ENV_A);
    const upstream = readFileSync(path.join(scratch, 'env', ENV_A, 'upstream'), 'utf8').trim() || null;
    const changed = new PodmanDeploymentRunner({ image: baseImage, instanceId: INSTANCE, envRoot: path.join(scratch, 'env'), scriptsDir: deployScriptsDir(), cookieNames: ['aico_session', 'aico_other'] });
    expect(await changed.ensureEnvironment({ environmentId: ENV_A, port: PORT_A, hostname: HOST_A, upstream })).toEqual({ status: 'ok', recreated: { network: false, edge: true } });
    const after = await changed.inspectEdge(ENV_A);
    expect(after).toMatchObject({ exists: true, running: true, port: PORT_A, hostIp: '127.0.0.1' });
    expect(after.configHash).not.toBe(before.configHash);
    expect((await changed.probeEdge({ port: PORT_A, hostname: HOST_A, mode: 'health', timeoutMs: 30_000 })).ok).toBe(true);
    // The new cookie name is stripped too: the edge runs with the configuration it was recreated for.
    expect((await viaEdge(PORT_A, '/api/cookie', { cookie: 'aico_other=x; theme=dark' })).text).toBe('theme=dark');
    // Unchanged again: kept as it is.
    expect(await changed.ensureEnvironment({ environmentId: ENV_A, port: PORT_A, hostname: HOST_A, upstream })).toEqual({ status: 'ok', recreated: { network: false, edge: false } });
  }, 120_000);

  it('stops smoke tests that write a file past the sandbox limit or fill their results directory, as a release failure (S6-1)', async () => {
    const pod = (await runner.listOwned()).pods.find((p) => p.environmentId === ENV_A && p.running);
    expect(pod).toBeDefined();
    const address = (await runner.addressOf(pod?.name ?? '', ENV_A)) ?? '';
    const limited = new PodmanDeploymentRunner({
      image: baseImage,
      instanceId: INSTANCE,
      envRoot: path.join(scratch, 'env'),
      scriptsDir: deployScriptsDir(),
      cookieNames: ['aico_session'],
      maxFileBytes: 1024 * 1024,
      maxResultsBytes: 3 * 1024 * 1024,
      watchdogIntervalMs: 200,
    });
    const smokeWith = async (name: string, script: string) => {
      const ws = path.join(scratch, name);
      mkdirSync(path.join(ws, '.aico'), { recursive: true });
      writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name, private: true, scripts: { smoke: 'node smoke.cjs' } }));
      writeFileSync(path.join(ws, 'smoke.cjs'), script);
      const resultsDir = path.join(scratch, `${name}-results`);
      mkdirSync(resultsDir, { recursive: true });
      return limited.runSmoke({ environmentId: ENV_A, deploymentId: pod?.deploymentId ?? randomUUID(), address, workspaceDir: ws, resultsDir, runId: randomUUID(), timeoutMs: 120_000, signal: new AbortController().signal });
    };
    // One file past RLIMIT_FSIZE.
    const big = await smokeWith('smoke-big', "require('node:fs').writeFileSync('.aico/big.bin', Buffer.alloc(4 * 1024 * 1024));");
    expect(big.status, big.log.toString()).toBe('failed');
    expect(big.summary).toMatch(/^file_limit: /);
    // Many files under it, past the results directory's limit: the watchdog stops the container.
    const many = await smokeWith(
      'smoke-many',
      "const fs = require('node:fs'); let i = 0; const t = setInterval(() => { fs.writeFileSync('.aico/f' + i++ + '.bin', Buffer.alloc(900 * 1024)); if (i > 40) clearInterval(t); }, 50); setTimeout(() => {}, 60000);",
    );
    expect(many.status, many.log.toString()).toBe('failed');
    expect(many.summary).toMatch(/^disk_limit: /);
    expect(podman(['ps', '-a', '-q', '--filter', `label=aico.instance=${INSTANCE}`, '--filter', 'label=aico.role=smoke'])).toBe('');
  }, 240_000);
});

/**
 * F1: the project template's own smoke tests (`npm run smoke`, template v3+) pass against a real deployed template app
 * with the workspace mounted read-only (only `.aico/` writable), as the release pipeline runs them. Needs the npm
 * registry for the template's install; skipped with AICO_SKIP_REGISTRY_TESTS=1.
 */
const TEMPLATE_DIR = path.resolve(import.meta.dirname, '..', '..', 'git-provider', 'template');
const registry = process.env.AICO_SKIP_REGISTRY_TESTS !== '1';
describe.skipIf(!available || !registry)('template smoke tests against a real deployment (integration, F1)', () => {
  it('installs and builds the template, deploys it and passes npm run smoke on a read-only workspace', async () => {
    const ws = path.join(scratch, 'tpl');
    cpSync(TEMPLATE_DIR, ws, { recursive: true, filter: (source) => !/node_modules|\/dist(\/|$)/.test(path.relative(TEMPLATE_DIR, source)) });
    const sandbox = new PodmanSandboxRunner({ image: baseImage, instanceId: INSTANCE, npmCacheRoot: path.join(scratch, 'npm-cache') });
    const step = (name: 'install' | 'build') => sandbox.run({ step: name, workspaceDir: ws, runId: randomUUID(), signal: new AbortController().signal, timeoutMs: 600_000 });
    for (const name of ['install', 'build'] as const) {
      const result = await step(name);
      expect(result.status, `${name}:\n${result.log.toString().slice(-3000)}`).toBe('passed');
    }
    const context = path.join(scratch, 'tpl-ctx');
    expect((await assembleImageContext({ workspaceDir: ws, contextDir: context, gatewayScript: path.join(deployScriptsDir(), 'gateway.mjs'), baseImage, revision: 'b'.repeat(40), version: '0.1.0-rc.1', projectId: PROJECT })).ok).toBe(true);
    const runtime = await sandbox.runtimeInstall({ appDir: path.join(context, 'app'), runId: randomUUID(), signal: new AbortController().signal, timeoutMs: 300_000 });
    expect(runtime.status, runtime.log.toString().slice(-3000)).toBe('passed');
    const built = await runner.buildImage({ contextDir: context, tag: `localhost/aico/${INSTANCE}-tpl:0.1.0-rc.1`, runId: randomUUID(), signal: new AbortController().signal, timeoutMs: 300_000 });
    expect(built.status, built.log.toString().slice(-3000)).toBe('built');
    const tplImage = built.status === 'built' ? built.imageId : '';
    const envId = randomUUID();
    expect(await runner.ensureEnvironment({ environmentId: envId, port: PORT_A + 12, hostname: hostOf(envId), upstream: null })).toMatchObject({ status: 'ok' });
    const deploymentId = randomUUID();
    const pod = await runner.startPod({ deploymentId, environmentId: envId, environment: 'staging', imageId: tplImage, releaseId: randomUUID(), releaseTag: 'v0.1.0-rc.1' });
    const health = await runner.probe({ environmentId: envId, address: pod.address, mode: 'health', timeoutMs: 60_000, signal: new AbortController().signal, deploymentId });
    expect(health.ok, health.log).toBe(true);
    const resultsDir = path.join(scratch, 'tpl-results');
    mkdirSync(resultsDir, { recursive: true });
    mkdirSync(path.join(ws, '.aico'), { recursive: true });
    const smoke = await runner.runSmoke({ environmentId: envId, deploymentId, address: pod.address, workspaceDir: ws, resultsDir, runId: randomUUID(), timeoutMs: 180_000, signal: new AbortController().signal });
    expect(smoke.status, smoke.log.toString().slice(-4000)).toBe('passed');
    // The JSON results the QA verification reads were written to the only writable mount.
    expect(JSON.parse(readFileSync(path.join(resultsDir, 'smoke-results.json'), 'utf8'))).toMatchObject({ numFailedTests: 0, numPassedTests: 2 });
    await runner.removePod(pod.podName);
  }, 900_000);
});
