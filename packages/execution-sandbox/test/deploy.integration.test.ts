import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PodmanDeploymentRunner } from '../src/deploy-podman.ts';
import { deployScriptsDir } from '../src/deploy-types.ts';
import { assembleImageContext, buildManifest } from '../src/image-context.ts';
import { preparePodman } from '../src/podman.ts';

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

async function viaEdge(port: number, p: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  const response = await fetch(`http://127.0.0.1:${port}${p}`, { headers, signal: AbortSignal.timeout(15_000) });
  return { status: response.status, text: await response.text() };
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
    expect(await runner.ensureEnvironment({ environmentId: ENV_A, port: PORT_A, upstream: null })).toMatchObject({ status: 'ok' });
    expect((await viaEdge(PORT_A, '/')).status).toBe(503);
    const pod = await runner.startPod({ deploymentId: randomUUID(), environmentId: ENV_A, environment: 'staging', imageId, releaseId: randomUUID(), releaseTag: 'v0.1.0-rc.1' });
    const signal = new AbortController().signal;
    const health = await runner.probe({ environmentId: ENV_A, address: pod.address, mode: 'health', timeoutMs: 60_000, signal, deploymentId: pod.podName.slice(5) });
    expect(health.ok, health.log).toBe(true);
    expect((await runner.probe({ environmentId: ENV_A, address: pod.address, mode: 'platform', timeoutMs: 10_000, signal, deploymentId: pod.podName.slice(5) })).ok).toBe(true);
    await runner.switchUpstream({ environmentId: ENV_A, address: pod.address });
    expect((await runner.probeEdge({ port: PORT_A, mode: 'platform', timeoutMs: 10_000 })).ok).toBe(true);
    expect((await viaEdge(PORT_A, '/api/release')).text).toBe('v0.1.0-rc.1');
    // Cookie isolation through the edge (REQ-41).
    expect((await viaEdge(PORT_A, '/api/cookie', { cookie: 'aico_session=secret; theme=dark' })).text).toBe('theme=dark');

    // Hardening inside the app container (AC-24.1).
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
    expect(await runner.ensureEnvironment({ environmentId: ENV_B, port: PORT_B, upstream: null })).toMatchObject({ status: 'ok' });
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
    await runner.stopPod(first?.name ?? '');
    expect(await runner.podState(first?.name ?? '')).toBe('stopped');
    expect((await viaEdge(PORT_A, '/api/release')).status).toBe(503);
    const again = await runner.startExistingPod(first?.name ?? '', ENV_A);
    await runner.switchUpstream({ environmentId: ENV_A, address: again.address });
    expect((await runner.probeEdge({ port: PORT_A, mode: 'health', timeoutMs: 60_000 })).ok).toBe(true);
    expect((await viaEdge(PORT_A, '/api/release')).text).toBe('v0.1.0-rc.1');
    // A dead edge is recreated on the same port (A-18).
    podman(['rm', '-f', `aico-edge-${ENV_A}`]);
    expect((await runner.inspectEdge(ENV_A)).exists).toBe(false);
    expect(await runner.ensureEnvironment({ environmentId: ENV_A, port: PORT_A, upstream: again.address })).toEqual({ status: 'ok', recreated: { network: false, edge: true } });
    expect((await runner.probeEdge({ port: PORT_A, mode: 'health', timeoutMs: 30_000 })).ok).toBe(true);
    // The upstream file is world-readable and holds only the address.
    expect(readFileSync(path.join(scratch, 'env', ENV_A, 'upstream'), 'utf8').trim()).toBe(again.address);
    await execFileAsync('true');
  }, 240_000);
});
