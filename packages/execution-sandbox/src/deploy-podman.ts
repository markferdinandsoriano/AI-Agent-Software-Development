import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  buildImageArgs,
  edgeRunArgs,
  EDGE_CONTAINER_PORT,
  networkCreateArgs,
  podContainerArgs,
  podCreateArgs,
  probeRunArgs,
  smokeRunArgs,
} from './deploy-args.ts';
import {
  ADDRESS_PATTERN,
  DEPLOYMENT_LABEL,
  DeployError,
  type DeploymentRunner,
  edgeNameFor,
  ENV_LABEL,
  type EnsureEnvironmentResult,
  type EnvironmentKind,
  IMAGE_ID_PATTERN,
  type ImageBuildRequest,
  type ImageBuildResult,
  networkNameFor,
  type OwnedResources,
  type PodState,
  type ProbeFailure,
  type ProbeResult,
  ROLE_LABEL,
  type SmokeRequest,
  type SmokeResult,
  type StartPodRequest,
  UUID_PATTERN,
} from './deploy-types.ts';
import { CappedLog, DEFAULT_LOG_CAP_BYTES } from './log.ts';
import { INSTANCE_LABEL, podmanEnvironment } from './podman.ts';

const execFileAsync = promisify(execFile);

export interface PodmanDeploymentOptions {
  /** The pinned base image (`repo@sha256:<digest>`): the edge runs on it and release images are built FROM it. */
  image: string;
  /** This worker installation (S-L2): every resource is labelled with it and only its own resources are ever touched. */
  instanceId: string;
  /** Absolute directory of per-environment run directories (`<envRoot>/<environmentId>/{config.json,upstream}`). */
  envRoot: string;
  /** The directory holding `edge.mjs` and `gateway.mjs` (deployScriptsDir by default). */
  scriptsDir: string;
  /** Cookie names the edge strips (WORKER_PLATFORM_COOKIE_NAMES; must include the API's session cookie name). */
  cookieNames: readonly string[];
  /** Which environment each id is (the edge's AICO_ENVIRONMENT); defaults to staging when unknown. */
  environmentOf?: (environmentId: string) => EnvironmentKind;
  podmanPath?: string;
  logCapBytes?: number;
}

interface RunOutcome {
  code: number | null;
  stdout: string;
  log: Buffer;
  logTruncated: boolean;
  stopped: 'timeout' | 'aborted' | null;
}

/** The `podman` deployment driver (ADR 0015). Every call is an argument array; nothing goes through a shell. */
export class PodmanDeploymentRunner implements DeploymentRunner {
  readonly name = 'podman' as const;
  private readonly podman: string;

  constructor(private readonly options: PodmanDeploymentOptions) {
    this.podman = options.podmanPath ?? 'podman';
    if (!path.isAbsolute(options.envRoot)) throw new DeployError('The environment directory must be an absolute path.', false);
  }

  private async exec(args: readonly string[], timeoutMs = 120_000): Promise<{ stdout: string; stderr: string }> {
    const { stdout, stderr } = await execFileAsync(this.podman, [...args], { env: podmanEnvironment(), timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
    return { stdout: String(stdout), stderr: String(stderr) };
  }

  private async ok(args: readonly string[]): Promise<boolean> {
    return this.exec(args).then(
      () => true,
      () => false,
    );
  }

  /** Runs podman to completion with a deadline and an abort signal, keeping a capped combined log and stdout. */
  private run(args: readonly string[], input: { timeoutMs: number; signal?: AbortSignal; killName?: string }): Promise<RunOutcome> {
    return new Promise((resolve) => {
      const log = new CappedLog(this.options.logCapBytes ?? DEFAULT_LOG_CAP_BYTES);
      let stdout = '';
      let stopped: RunOutcome['stopped'] = null;
      const child = spawn(this.podman, [...args], { shell: false, stdio: ['ignore', 'pipe', 'pipe'], env: podmanEnvironment() });
      const stop = (reason: 'timeout' | 'aborted') => {
        if (stopped) return;
        stopped = reason;
        if (input.killName) void this.exec(['rm', '-f', '--ignore', input.killName]).catch(() => undefined);
        child.kill('SIGKILL');
      };
      const timer = setTimeout(() => stop('timeout'), input.timeoutMs);
      const onAbort = () => stop('aborted');
      input.signal?.addEventListener('abort', onAbort, { once: true });
      if (input.signal?.aborted) stop('aborted');
      child.stdout.on('data', (chunk: Buffer) => {
        log.write(chunk);
        if (stdout.length < 1024 * 1024) stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => log.write(chunk));
      const finish = (code: number | null) => {
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', onAbort);
        resolve({ code, stdout, log: log.toBuffer(), logTruncated: log.truncated, stopped });
      };
      child.on('error', () => finish(null));
      child.on('close', (code) => finish(code));
    });
  }

  // ---- Images ----

  async buildImage(request: ImageBuildRequest): Promise<ImageBuildResult> {
    const scratch = await mkdtemp(path.join(tmpdir(), 'aico-iid-'));
    const iidFile = path.join(scratch, 'iid');
    try {
      const args = buildImageArgs({ contextDir: request.contextDir, tag: request.tag, iidFile, instanceId: this.options.instanceId });
      const outcome = await this.run(args, { timeoutMs: request.timeoutMs, signal: request.signal });
      if (outcome.stopped === 'aborted') return { status: 'error', log: outcome.log, summary: 'The image build was stopped.', aborted: true };
      if (outcome.stopped === 'timeout') return { status: 'error', log: outcome.log, summary: 'The image build ran out of time.' };
      if (outcome.code !== 0) {
        // 125: podman could not run the build (infrastructure); other codes: the build itself failed.
        return { status: outcome.code === 125 || outcome.code === null ? 'error' : 'failed', log: outcome.log, summary: `podman build exited with code ${outcome.code ?? 'signal'}.` };
      }
      const raw = (await readFile(iidFile, 'utf8').catch(() => '')).trim();
      const imageId = raw.startsWith('sha256:') ? raw : `sha256:${raw}`;
      if (!IMAGE_ID_PATTERN.test(imageId)) return { status: 'error', log: outcome.log, summary: 'podman build reported no image id.' };
      const size = Number((await this.exec(['image', 'inspect', '--format', '{{.Size}}', imageId])).stdout.trim());
      return { status: 'built', imageId, sizeBytes: Number.isFinite(size) ? size : 0, log: outcome.log, summary: `Built ${imageId.slice(0, 19)}.` };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  imageExists(imageId: string): Promise<boolean> {
    if (!IMAGE_ID_PATTERN.test(imageId)) return Promise.resolve(false);
    return this.ok(['image', 'exists', imageId]);
  }

  async removeImage(imageId: string): Promise<void> {
    if (!IMAGE_ID_PATTERN.test(imageId)) return;
    await this.exec(['rmi', '-f', '--ignore', imageId]).catch(() => undefined);
  }

  // ---- Environments ----

  private envDir(environmentId: string): string {
    if (!UUID_PATTERN.test(environmentId)) throw new DeployError('The environment id must be a lowercase uuid.', false);
    return path.join(this.options.envRoot, environmentId);
  }

  /** Write, fsync, rename: the edge never reads a half-written file. World-readable (the edge runs as a mapped uid). */
  private async atomicWrite(file: string, content: string): Promise<void> {
    const temp = `${file}.tmp-${randomBytes(6).toString('hex')}`;
    const handle = await open(temp, 'w', 0o644);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, file);
  }

  async switchUpstream(request: { environmentId: string; address: string | null }): Promise<void> {
    if (request.address !== null && !ADDRESS_PATTERN.test(request.address)) throw new DeployError('Invalid gateway address.', false);
    const dir = this.envDir(request.environmentId);
    await mkdir(dir, { recursive: true, mode: 0o755 });
    await this.atomicWrite(path.join(dir, 'upstream'), request.address ? `${request.address}\n` : '');
  }

  async inspectEdge(environmentId: string): Promise<{ exists: boolean; running: boolean; port: number | null }> {
    try {
      const { stdout } = await this.exec(['container', 'inspect', '--format', '{{.State.Running}}|{{json .HostConfig.PortBindings}}', edgeNameFor(environmentId)]);
      const [running, bindings] = stdout.trim().split('|');
      const parsed = JSON.parse(bindings ?? '{}') as Record<string, { HostIp?: string; HostPort?: string }[] | null>;
      const port = Number(parsed[`${EDGE_CONTAINER_PORT}/tcp`]?.[0]?.HostPort ?? NaN);
      return { exists: true, running: running === 'true', port: Number.isFinite(port) ? port : null };
    } catch {
      return { exists: false, running: false, port: null };
    }
  }

  async ensureEnvironment(request: { environmentId: string; port: number; upstream: string | null; environment?: EnvironmentKind }): Promise<EnsureEnvironmentResult> {
    const recreated = { network: false, edge: false };
    try {
      const dir = this.envDir(request.environmentId);
      await mkdir(dir, { recursive: true, mode: 0o755 });
      await this.atomicWrite(path.join(dir, 'config.json'), `${JSON.stringify({ cookieNames: this.options.cookieNames })}\n`);
      await this.switchUpstream({ environmentId: request.environmentId, address: request.upstream });
      if (!(await this.ok(['network', 'exists', networkNameFor(request.environmentId)]))) {
        await this.exec(networkCreateArgs({ environmentId: request.environmentId, instanceId: this.options.instanceId }));
        recreated.network = true;
      }
      const edge = await this.inspectEdge(request.environmentId);
      if (edge.exists && edge.port === request.port) {
        if (!edge.running) await this.exec(['start', edgeNameFor(request.environmentId)]);
        return { status: 'ok', recreated };
      }
      if (edge.exists) await this.exec(['rm', '-f', '--ignore', edgeNameFor(request.environmentId)]);
      const started = await this.startEdge(request.environmentId, request.port, request.environment);
      if (started !== 'ok') return started === 'port_in_use' ? { status: 'port_in_use' } : { status: 'error', message: 'The environment edge could not start.' };
      recreated.edge = true;
      return { status: 'ok', recreated };
    } catch (error) {
      return { status: 'error', message: error instanceof Error ? error.message.slice(0, 300) : 'podman failed' };
    }
  }

  private async startEdge(environmentId: string, port: number, environment?: EnvironmentKind): Promise<'ok' | 'port_in_use' | 'error'> {
    const args = edgeRunArgs({
      environmentId,
      environment: environment ?? this.options.environmentOf?.(environmentId) ?? 'staging',
      port,
      image: this.options.image,
      edgeScript: path.join(this.options.scriptsDir, 'edge.mjs'),
      runDir: this.envDir(environmentId),
      instanceId: this.options.instanceId,
    });
    try {
      await this.exec(args);
      return 'ok';
    } catch (error) {
      const text = `${(error as { stderr?: string }).stderr ?? ''} ${error instanceof Error ? error.message : ''}`;
      await this.exec(['rm', '-f', '--ignore', edgeNameFor(environmentId)]).catch(() => undefined);
      return /address already in use|EADDRINUSE|bind/i.test(text) ? 'port_in_use' : 'error';
    }
  }

  async recreateEdge(environmentId: string, port: number, environment?: EnvironmentKind): Promise<boolean> {
    await this.exec(['rm', '-f', '--ignore', edgeNameFor(environmentId)]).catch(() => undefined);
    return (await this.startEdge(environmentId, port, environment)) === 'ok';
  }

  // ---- Pods ----

  private async podAddress(podName: string, environmentId: string): Promise<string> {
    const { stdout } = await this.exec(['pod', 'inspect', '--format', '{{.InfraContainerID}}', podName]);
    const infra = stdout.trim();
    const networks = JSON.parse((await this.exec(['container', 'inspect', '--format', '{{json .NetworkSettings.Networks}}', infra])).stdout.trim() || '{}') as Record<
      string,
      { IPAddress?: string }
    >;
    const ip = networks[networkNameFor(environmentId)]?.IPAddress ?? '';
    const address = `${ip}:${EDGE_CONTAINER_PORT}`;
    if (!ADDRESS_PATTERN.test(address)) throw new DeployError('The deployment has no address on its environment network.');
    return address;
  }

  async startPod(request: StartPodRequest): Promise<{ podName: string; address: string }> {
    const base = { deploymentId: request.deploymentId, environmentId: request.environmentId, releaseId: request.releaseId, instanceId: this.options.instanceId };
    const podName = podCreateArgs(base)[3] as string;
    try {
      await this.exec(podCreateArgs(base));
      for (const role of ['app', 'gateway'] as const) {
        await this.exec(podContainerArgs({ ...base, role, environment: request.environment, releaseTag: request.releaseTag, imageId: request.imageId }));
      }
      return { podName, address: await this.podAddress(podName, request.environmentId) };
    } catch (error) {
      await this.removePod(podName);
      if (error instanceof DeployError) throw error;
      const text = `${(error as { stderr?: string }).stderr ?? ''}`;
      throw new DeployError(/image not known|no such image/i.test(text) ? 'release_image_missing' : 'The deployment pod could not start.');
    }
  }

  async startExistingPod(podName: string, environmentId: string): Promise<{ address: string }> {
    await this.exec(['pod', 'start', podName]).catch(() => {
      throw new DeployError('The previous deployment could not be started again.');
    });
    return { address: await this.podAddress(podName, environmentId) };
  }

  async addressOf(podName: string, environmentId: string): Promise<string | null> {
    if ((await this.podState(podName)) !== 'running') return null;
    return this.podAddress(podName, environmentId).catch(() => null);
  }

  async podState(podName: string): Promise<PodState> {
    try {
      const { stdout } = await this.exec(['pod', 'inspect', '--format', '{{.State}}', podName]);
      return stdout.trim().toLowerCase() === 'running' ? 'running' : 'stopped';
    } catch {
      return 'missing';
    }
  }

  async stopPod(podName: string): Promise<void> {
    await this.exec(['pod', 'stop', '-t', '5', '--ignore', podName]).catch(() => undefined);
  }

  async removePod(podName: string): Promise<void> {
    await this.exec(['pod', 'rm', '-f', '--ignore', podName]).catch(() => undefined);
  }

  // ---- Probes and smoke tests ----

  async probe(request: { environmentId: string; address: string; mode: 'health' | 'platform'; timeoutMs: number; signal: AbortSignal; deploymentId: string; runId?: string | null }): Promise<ProbeResult> {
    const containerName = `aico-probe-${request.deploymentId}-${randomBytes(3).toString('hex')}`;
    const args = probeRunArgs({
      containerName,
      environmentId: request.environmentId,
      deploymentId: request.deploymentId,
      address: request.address,
      mode: request.mode,
      totalMs: request.timeoutMs,
      image: this.options.image,
      instanceId: this.options.instanceId,
      runId: request.runId ?? null,
    });
    const outcome = await this.run(args, { timeoutMs: request.timeoutMs + 60_000, signal: request.signal, killName: containerName });
    const results = parseProbeLines(outcome.stdout);
    const infrastructure = outcome.code === null || outcome.code === 125 || outcome.code === 126 || outcome.code === 127 || (outcome.code !== 0 && results.length === 0);
    const failures: ProbeFailure[] = results.flatMap((r) => (!r.ok && r.probe !== 'platform' ? [{ probe: r.probe, detail: r.detail }] : []));
    return { ok: outcome.code === 0 && failures.length === 0, failures, log: outcome.log.toString('utf8').slice(-8192), infrastructure: infrastructure && outcome.stopped !== 'aborted' };
  }

  probeEdge(request: { port: number; mode: 'health' | 'platform'; timeoutMs: number }): Promise<ProbeResult> {
    return probeFromHost(`http://127.0.0.1:${request.port}`, request.mode, request.timeoutMs);
  }

  async runSmoke(request: SmokeRequest): Promise<SmokeResult> {
    const started = Date.now();
    const containerName = `aico-smoke-${request.deploymentId}-${randomBytes(3).toString('hex')}`;
    const args = smokeRunArgs({
      containerName,
      environmentId: request.environmentId,
      deploymentId: request.deploymentId,
      address: request.address,
      workspaceDir: request.workspaceDir,
      resultsDir: request.resultsDir,
      timeoutSeconds: Math.ceil(request.timeoutMs / 1000) + 5,
      image: this.options.image,
      instanceId: this.options.instanceId,
      runId: request.runId,
    });
    const outcome = await this.run(args, { timeoutMs: request.timeoutMs, signal: request.signal, killName: containerName });
    const base = { durationMs: Date.now() - started, log: outcome.log, logTruncated: outcome.logTruncated };
    if (outcome.stopped === 'aborted') return { ...base, status: 'error', exitCode: null, summary: 'The smoke tests were stopped.', aborted: true };
    if (outcome.stopped === 'timeout') return { ...base, status: 'timed_out', exitCode: null, summary: `npm run smoke ran longer than ${Math.round(request.timeoutMs / 1000)} s and was stopped.`, aborted: false };
    if (outcome.code === null || outcome.code === 125 || outcome.code === 126) {
      return { ...base, status: 'error', exitCode: outcome.code, summary: `The smoke container could not run (podman exit ${outcome.code ?? 'signal'}).`, aborted: false };
    }
    if (outcome.code === 0) return { ...base, status: 'passed', exitCode: 0, summary: 'npm run smoke passed.', aborted: false };
    return { ...base, status: 'failed', exitCode: outcome.code, summary: `npm run smoke exited with code ${outcome.code}.`, aborted: false };
  }

  // ---- Inventory ----

  async listOwned(): Promise<OwnedResources> {
    const instance = `label=${INSTANCE_LABEL}=${this.options.instanceId}`;
    const pods = JSON.parse((await this.exec(['pod', 'ps', '--filter', instance, '--format', 'json'])).stdout || '[]') as { Name: string; Status?: string; Labels?: Record<string, string> | null }[];
    const edges = JSON.parse((await this.exec(['ps', '-a', '--filter', instance, '--filter', `label=${ROLE_LABEL}=edge`, '--format', 'json'])).stdout || '[]') as {
      State?: string;
      Labels?: Record<string, string> | null;
    }[];
    const networks = (await this.exec(['network', 'ls', '--filter', instance, '--format', '{{.Name}}'])).stdout.split('\n').map((n) => n.trim()).filter(Boolean);
    return {
      pods: pods.map((pod) => ({
        name: pod.Name,
        deploymentId: pod.Labels?.[DEPLOYMENT_LABEL] || null,
        environmentId: pod.Labels?.[ENV_LABEL] || null,
        running: (pod.Status ?? '').toLowerCase() === 'running',
      })),
      edges: edges.flatMap((edge) => (edge.Labels?.[ENV_LABEL] ? [{ environmentId: edge.Labels[ENV_LABEL] as string, running: (edge.State ?? '').toLowerCase() === 'running' }] : [])),
      networks,
    };
  }

  /**
   * Removes every container, pod, network and image of this instance (tests and an operator's cleanup). Never touches
   * resources of another instance.
   */
  async removeAll(): Promise<void> {
    const instance = `label=${INSTANCE_LABEL}=${this.options.instanceId}`;
    for (const pod of (await this.listOwned()).pods) await this.removePod(pod.name);
    const containers = (await this.exec(['ps', '-a', '-q', '--filter', instance]).catch(() => ({ stdout: '' }))).stdout.split('\n').filter(Boolean);
    for (const id of containers) await this.exec(['rm', '-f', '--ignore', id]).catch(() => undefined);
    const networks = (await this.exec(['network', 'ls', '-q', '--filter', instance]).catch(() => ({ stdout: '' }))).stdout.split('\n').filter(Boolean);
    for (const id of networks) await this.exec(['network', 'rm', '-f', id]).catch(() => undefined);
    const images = (await this.exec(['images', '-q', '--filter', instance]).catch(() => ({ stdout: '' }))).stdout.split('\n').filter(Boolean);
    for (const id of new Set(images)) await this.exec(['rmi', '-f', '--ignore', id]).catch(() => undefined);
  }
}

/** The probe container's JSON lines (platform script output); anything else is ignored. */
export function parseProbeLines(stdout: string): { probe: ProbeFailure['probe'] | 'platform'; ok: boolean; detail: string }[] {
  const out: { probe: ProbeFailure['probe'] | 'platform'; ok: boolean; detail: string }[] = [];
  for (const line of stdout.split('\n').slice(0, 20)) {
    try {
      const value = JSON.parse(line) as { probe?: unknown; ok?: unknown; detail?: unknown };
      if ((value.probe === 'health' || value.probe === 'index' || value.probe === 'api_health' || value.probe === 'platform') && typeof value.ok === 'boolean') {
        out.push({ probe: value.probe, ok: value.ok, detail: typeof value.detail === 'string' ? value.detail.slice(0, 200) : '' });
      }
    } catch {
      // not a probe line
    }
  }
  return out;
}

/** The same probes from the host (through the edge on 127.0.0.1): 2 s per request, `health` retried until `timeoutMs`. */
export async function probeFromHost(base: string, mode: 'health' | 'platform', timeoutMs: number): Promise<ProbeResult> {
  const get = async (p: string) => {
    try {
      const response = await fetch(`${base}${p}`, { signal: AbortSignal.timeout(2_000), redirect: 'manual' });
      const body = (await response.text()).slice(0, 4096);
      return { status: response.status, type: response.headers.get('content-type') ?? '', body };
    } catch {
      return { status: 0, type: '', body: '' };
    }
  };
  if (mode === 'health') {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const last = await get('/__aico/health');
      if (last.status === 200) return { ok: true, failures: [], log: 'GET /__aico/health answered 200\n', infrastructure: false };
      if (Date.now() + 1_000 > deadline) {
        const detail = `GET /__aico/health answered ${last.status}`;
        return { ok: false, failures: [{ probe: 'health', detail }], log: `${detail}\n`, infrastructure: false };
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  const failures: ProbeFailure[] = [];
  const index = await get('/');
  if (!(index.status === 200 && index.type.includes('text/html'))) failures.push({ probe: 'index', detail: `GET / answered ${index.status} ${index.type.slice(0, 60)}` });
  const api = await get('/api/health');
  let healthy = false;
  try {
    healthy = api.status === 200 && (JSON.parse(api.body) as { status?: unknown }).status === 'ok';
  } catch {
    healthy = false;
  }
  if (!healthy) failures.push({ probe: 'api_health', detail: `GET /api/health answered ${api.status}` });
  return { ok: failures.length === 0, failures, log: failures.map((f) => f.detail).join('\n') || 'GET / and GET /api/health passed\n', infrastructure: false };
}

/** Writes nothing; kept for symmetry with the sandbox runner (used by tests to prepare a results directory). */
export async function prepareResultsDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(dir, '.keep'), '');
}
