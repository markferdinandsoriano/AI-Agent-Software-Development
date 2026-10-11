import { createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  DeployError,
  type DeploymentRunner,
  type EnsureEnvironmentResult,
  type ImageBuildRequest,
  type ImageBuildResult,
  type OwnedResources,
  type PodState,
  type ProbeResult,
  type SmokeRequest,
  type SmokeResult,
  type StartPodRequest,
} from './deploy-types.ts';

/** WORKER_FAKE_DEPLOY: what the fake deployments do (test knob; refused in production). */
export type FakeDeployMode = 'healthy' | 'unhealthy' | 'smoke_fail';

/** One recorded operation of the fake (tests assert their order). */
export interface FakeDeployCall {
  op: string;
  environmentId?: string;
  podName?: string;
  address?: string | null;
  imageId?: string;
}

export interface FakeDeploymentOptions {
  mode?: FakeDeployMode;
  /** Size every built image reports (default 50 MB). */
  imageSizeBytes?: number;
  /** Ports another process holds: the edge cannot publish them (port_in_use, A-17). */
  portsInUse?: Set<number>;
  /**
   * Per-operation overrides (test hooks): return a value to replace the default result of `build`, `probe`, `probeEdge`,
   * `smoke` or `ensure`, or throw to fail the operation.
   */
  respond?: (op: 'build' | 'probe' | 'probeEdge' | 'smoke' | 'ensure' | 'startPod', request: unknown) => unknown;
  /** Defaults to process.env.NODE_ENV; `production` is refused. */
  nodeEnv?: string;
}

interface FakePod {
  environmentId: string;
  deploymentId: string;
  running: boolean;
  address: string;
  imageId: string;
}

/**
 * The deterministic `fake` deployment driver (tests and e2e): pods, ports and images in memory, no real bind, no
 * container. Health and smoke outcomes follow `mode` and the test hooks. Refused under NODE_ENV=production.
 */
export class FakeDeploymentRunner implements DeploymentRunner {
  readonly name = 'fake' as const;
  readonly calls: FakeDeployCall[] = [];
  readonly images = new Map<string, { tag: string; sizeBytes: number }>();
  /** `edgeExists` false: no edge container; `edgeRunning` false with `edgeExists`: a stopped edge (F6). */
  readonly environments = new Map<string, { port: number; hostname: string | null; upstream: string | null; edgeRunning: boolean; edgeExists: boolean; network: boolean }>();
  readonly pods = new Map<string, FakePod>();
  mode: FakeDeployMode;
  private nextAddress = 2;

  constructor(private readonly options: FakeDeploymentOptions = {}) {
    if ((options.nodeEnv ?? process.env.NODE_ENV) === 'production') throw new DeployError('The fake deployment driver runs nothing and is refused in production.', false);
    this.mode = options.mode ?? 'healthy';
  }

  private override<T>(op: Parameters<NonNullable<FakeDeploymentOptions['respond']>>[0], request: unknown): T | undefined {
    return this.options.respond?.(op, request) as T | undefined;
  }

  async buildImage(request: ImageBuildRequest): Promise<ImageBuildResult> {
    this.calls.push({ op: 'buildImage' });
    const custom = this.override<ImageBuildResult>('build', request);
    if (custom) {
      if (custom.status === 'built') this.images.set(custom.imageId, { tag: request.tag, sizeBytes: custom.sizeBytes });
      return custom;
    }
    if (request.signal.aborted) return { status: 'error', log: Buffer.from('[fake build] stopped\n'), summary: 'The image build was stopped.', aborted: true };
    const imageId = `sha256:${createHash('sha256').update(`${request.tag}|${randomBytes(8).toString('hex')}`).digest('hex')}`;
    const sizeBytes = this.options.imageSizeBytes ?? 50 * 1024 * 1024;
    this.images.set(imageId, { tag: request.tag, sizeBytes });
    return { status: 'built', imageId, sizeBytes, log: Buffer.from(`[fake build] ${request.tag}\n`), summary: `Built ${imageId.slice(0, 19)}.` };
  }

  async imageExists(imageId: string): Promise<boolean> {
    return this.images.has(imageId);
  }

  async removeImage(imageId: string): Promise<void> {
    this.calls.push({ op: 'removeImage', imageId });
    this.images.delete(imageId);
  }

  async ensureEnvironment(request: { environmentId: string; port: number; hostname: string; upstream: string | null; environment?: 'staging' | 'production' }): Promise<EnsureEnvironmentResult> {
    this.calls.push({ op: 'ensureEnvironment', environmentId: request.environmentId, address: request.upstream });
    const custom = this.override<EnsureEnvironmentResult>('ensure', request);
    if (custom) return custom;
    const existing = this.environments.get(request.environmentId);
    if (this.options.portsInUse?.has(request.port) && existing?.port !== request.port) return { status: 'port_in_use' };
    // A stopped edge with the same configuration is started again (not recreated); another configuration recreates it (S6-6).
    const recreated = { network: !existing?.network, edge: !existing || !existing.edgeExists || existing.port !== request.port || existing.hostname !== request.hostname };
    this.environments.set(request.environmentId, { port: request.port, hostname: request.hostname, upstream: request.upstream, edgeRunning: true, edgeExists: true, network: true });
    return { status: 'ok', recreated };
  }

  async stopEdge(environmentId: string): Promise<void> {
    this.calls.push({ op: 'stopEdge', environmentId });
    const env = this.environments.get(environmentId);
    if (env) env.edgeRunning = false;
  }

  async startPod(request: StartPodRequest): Promise<{ podName: string; address: string }> {
    this.override('startPod', request);
    if (!this.images.has(request.imageId)) throw new DeployError('release_image_missing');
    const podName = `aico-${request.deploymentId}`;
    const address = `10.89.0.${this.nextAddress++ % 250}:8080`;
    this.pods.set(podName, { environmentId: request.environmentId, deploymentId: request.deploymentId, running: true, address, imageId: request.imageId });
    this.calls.push({ op: 'startPod', environmentId: request.environmentId, podName, address });
    return { podName, address };
  }

  async startExistingPod(podName: string): Promise<{ address: string }> {
    const pod = this.pods.get(podName);
    if (!pod) throw new DeployError('The previous deployment could not be started again.');
    pod.running = true;
    this.calls.push({ op: 'startExistingPod', podName, address: pod.address });
    return { address: pod.address };
  }

  async addressOf(podName: string): Promise<string | null> {
    const pod = this.pods.get(podName);
    return pod?.running ? pod.address : null;
  }

  async podState(podName: string): Promise<PodState> {
    const pod = this.pods.get(podName);
    return !pod ? 'missing' : pod.running ? 'running' : 'stopped';
  }

  async probe(request: { environmentId: string; address: string; mode: 'health' | 'platform'; timeoutMs: number; signal: AbortSignal; deploymentId: string }): Promise<ProbeResult> {
    this.calls.push({ op: `probe:${request.mode}`, environmentId: request.environmentId, address: request.address });
    const custom = this.override<ProbeResult>('probe', request);
    if (custom) return custom;
    if (this.mode === 'unhealthy') {
      return request.mode === 'health'
        ? { ok: false, failures: [{ probe: 'health', detail: 'GET /__aico/health answered 503' }], log: '[fake probe] unhealthy\n', infrastructure: false }
        : { ok: false, failures: [{ probe: 'api_health', detail: 'GET /api/health answered 503' }], log: '[fake probe] unhealthy\n', infrastructure: false };
    }
    return { ok: true, failures: [], log: `[fake probe] ${request.mode} passed\n`, infrastructure: false };
  }

  async probeEdge(request: { port: number; hostname: string; mode: 'health' | 'platform'; timeoutMs: number }): Promise<ProbeResult> {
    this.calls.push({ op: `probeEdge:${request.mode}` });
    const custom = this.override<ProbeResult>('probeEdge', request);
    if (custom) return custom;
    const env = [...this.environments.values()].find((e) => e.port === request.port);
    if (env && env.hostname !== request.hostname) {
      return { ok: false, failures: [{ probe: 'health', detail: 'GET /__aico/health answered 421' }], log: '[fake edge] misdirected request\n', infrastructure: false };
    }
    if (!env || !env.edgeRunning || !env.upstream || this.mode === 'unhealthy') {
      return { ok: false, failures: [{ probe: 'health', detail: 'GET /__aico/health answered 503' }], log: '[fake edge] not serving\n', infrastructure: false };
    }
    return { ok: true, failures: [], log: '[fake edge] passed\n', infrastructure: false };
  }

  async runSmoke(request: SmokeRequest): Promise<SmokeResult> {
    this.calls.push({ op: 'runSmoke', environmentId: request.environmentId, address: request.address });
    const custom = this.override<SmokeResult>('smoke', request);
    if (custom) return custom;
    const failed = this.mode === 'smoke_fail';
    const report = {
      numTotalTests: 2,
      numPassedTests: failed ? 1 : 2,
      numFailedTests: failed ? 1 : 0,
      numPendingTests: 0,
      success: !failed,
      testResults: [
        {
          name: '/workspace/smoke/health.smoke.test.ts',
          status: failed ? 'failed' : 'passed',
          assertionResults: [
            { fullName: 'health answers GET /api/health with {"status":"ok"}', status: failed ? 'failed' : 'passed' },
            { fullName: 'health serves the web app at /', status: 'passed' },
          ],
        },
      ],
    };
    await mkdir(request.resultsDir, { recursive: true });
    await writeFile(path.join(request.resultsDir, 'smoke-results.json'), JSON.stringify(report));
    const log = Buffer.from(failed ? '[fake smoke] FAIL health answers GET /api/health\nexpected 200, got 503\n' : '[fake smoke] 2 passed\n');
    return failed
      ? { status: 'failed', exitCode: 1, durationMs: 1, log, logTruncated: false, summary: 'npm run smoke exited with code 1.', aborted: false }
      : { status: 'passed', exitCode: 0, durationMs: 1, log, logTruncated: false, summary: 'npm run smoke passed.', aborted: false };
  }

  async switchUpstream(request: { environmentId: string; address: string | null }): Promise<void> {
    this.calls.push({ op: 'switchUpstream', environmentId: request.environmentId, address: request.address });
    const env = this.environments.get(request.environmentId);
    if (env) env.upstream = request.address;
    else this.environments.set(request.environmentId, { port: 0, hostname: null, upstream: request.address, edgeRunning: false, edgeExists: false, network: false });
  }

  async stopPod(podName: string): Promise<void> {
    this.calls.push({ op: 'stopPod', podName });
    const pod = this.pods.get(podName);
    if (pod) pod.running = false;
  }

  async removePod(podName: string): Promise<void> {
    this.calls.push({ op: 'removePod', podName });
    this.pods.delete(podName);
  }

  async listOwned(): Promise<OwnedResources> {
    return {
      pods: [...this.pods.entries()].map(([name, pod]) => ({ name, deploymentId: pod.deploymentId, environmentId: pod.environmentId, running: pod.running })),
      edges: [...this.environments.entries()].filter(([, env]) => env.port > 0 && env.edgeExists).map(([environmentId, env]) => ({ environmentId, running: env.edgeRunning })),
      networks: [...this.environments.entries()].filter(([, env]) => env.network).map(([id]) => `aico-env-${id}`),
    };
  }

  async inspectEdge(environmentId: string): Promise<{ exists: boolean; running: boolean }> {
    const env = this.environments.get(environmentId);
    return { exists: env !== undefined && env.port > 0 && env.edgeExists, running: env?.edgeRunning ?? false };
  }

  async recreateEdge(environmentId: string, port: number, hostname: string): Promise<boolean> {
    this.calls.push({ op: 'recreateEdge', environmentId });
    const env = this.environments.get(environmentId);
    if (!env) return false;
    env.port = port;
    env.hostname = hostname;
    env.edgeRunning = true;
    env.edgeExists = true;
    return true;
  }

  /** Test hook: the edge container died (OOM, crash) and is gone. */
  killEdge(environmentId: string): void {
    const env = this.environments.get(environmentId);
    if (env) {
      env.edgeRunning = false;
      env.edgeExists = false;
    }
  }
}
