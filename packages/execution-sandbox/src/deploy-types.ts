import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Phase 6 deployment runtime (ADR 0015): hardened rootless Podman deployments of a COPY-only release image behind a
 * platform edge on 127.0.0.1. The orchestrator drives it; this package runs podman with argument arrays only and owns
 * the platform scripts (`edge.mjs`, `gateway.mjs`). Node built-ins only.
 */

export type EnvironmentKind = 'staging' | 'production';

/** Labels of deployment containers. Never `aico.managed`: the sandbox sweep must never touch an environment. */
export const ENV_LABEL = 'aico.env';
export const DEPLOYMENT_LABEL = 'aico.deployment';
export const RELEASE_LABEL = 'aico.release';
/** Which container role a deployment container plays (edge, app, gateway, probe, smoke). */
export const ROLE_LABEL = 'aico.role';

export interface ImageBuildRequest {
  /** The assembled context (see assembleImageContext): `app/`, `gateway.mjs` and the generated `Containerfile`. */
  contextDir: string;
  /** `localhost/aico/<projectId>:<version>-rc.<n>`. */
  tag: string;
  runId: string;
  signal: AbortSignal;
  timeoutMs: number;
}

export type ImageBuildResult =
  | { status: 'built'; imageId: string; sizeBytes: number; log: Buffer; summary: string }
  /** `failed`: podman ran and refused the build; `error`: podman could not run (infrastructure). */
  | { status: 'failed' | 'error'; log: Buffer; summary: string; aborted?: boolean };

export type EnsureEnvironmentResult =
  | { status: 'ok'; recreated: { network: boolean; edge: boolean } }
  /** The edge could not publish its port and no edge of ours holds it (A-17): allocate another port. */
  | { status: 'port_in_use' }
  /** `message` is user-visible (it reaches the deployment log): a fixed sentence, never podman's output (CR-3). */
  | { status: 'error'; message: string };

/**
 * What podman said when it failed (CR-3): its command line, host paths and stderr. For the worker's log only, never a
 * user-visible message or log.
 */
export interface DeployDiagnostic {
  operation: 'ensure_environment' | 'start_edge' | 'start_pod' | 'start_existing_pod' | 'build_image' | 'probe' | 'smoke';
  environmentId?: string;
  deploymentId?: string;
  /** Capped at 2000 characters. */
  detail: string;
}

export interface StartPodRequest {
  deploymentId: string;
  environmentId: string;
  environment: EnvironmentKind;
  /** The image id (`sha256:<64 hex>`): deployments use the id, never a tag. */
  imageId: string;
  releaseId: string;
  /** `AICO_RELEASE`: the release tag shown to the app (version and candidate only). */
  releaseTag: string;
}

export type PodState = 'running' | 'stopped' | 'missing';

export interface ProbeFailure {
  /** `health`, `index` (GET / not 200 text/html) or `api_health` (GET /api/health not 200 {"status":"ok"}). */
  probe: 'health' | 'index' | 'api_health';
  detail: string;
}

export interface ProbeResult {
  ok: boolean;
  failures: ProbeFailure[];
  log: string;
  /** True when podman itself failed (no probe ran): infrastructure, not the release. */
  infrastructure: boolean;
}

export interface SmokeRequest {
  environmentId: string;
  deploymentId: string;
  /** The new deployment's gateway (`<ip>:8080`). */
  address: string;
  /** The release workspace (mounted read-only); its `.aico/` is replaced by `resultsDir` (writable). */
  workspaceDir: string;
  resultsDir: string;
  runId: string;
  timeoutMs: number;
  signal: AbortSignal;
}

/** The smoke tests' JSON results, in the results directory (the only writable mount of the smoke container). */
export const SMOKE_RESULTS_FILE = 'smoke-results.json';

export interface SmokeResult {
  status: 'passed' | 'failed' | 'timed_out' | 'error';
  exitCode: number | null;
  durationMs: number;
  log: Buffer;
  logTruncated: boolean;
  summary: string;
  aborted: boolean;
}

export interface OwnedPod {
  name: string;
  deploymentId: string | null;
  environmentId: string | null;
  running: boolean;
}

export interface OwnedResources {
  pods: OwnedPod[];
  edges: { environmentId: string; running: boolean }[];
  networks: string[];
}

export interface DeploymentRunner {
  readonly name: 'podman' | 'fake';
  /** `podman build --network=none --pull=never` of the generated COPY-only Containerfile. */
  buildImage(request: ImageBuildRequest): Promise<ImageBuildResult>;
  imageExists(imageId: string): Promise<boolean>;
  removeImage(imageId: string): Promise<void>;
  /**
   * Idempotent, at the start of every operation but stop: the environment's `--internal` network, its config and
   * upstream files (from the database: `upstream` is the current gateway or null), and its edge publishing
   * 127.0.0.1:<port> for `http://<hostname>:<port>` only (S6-2). A stopped edge is started again; an edge started with
   * another configuration (cookie names, hostname, port, publish network or address, image, script) is recreated (S6-6).
   */
  ensureEnvironment(request: { environmentId: string; port: number; hostname: string; upstream: string | null; environment?: EnvironmentKind }): Promise<EnsureEnvironmentResult>;
  /** Stops the edge of a stopped environment (F6); its port stays the environment's, and the next operation starts it. */
  stopEdge(environmentId: string): Promise<void>;
  /** Creates the deployment's pod (app + gateway) on the environment network; returns its gateway address. */
  startPod(request: StartPodRequest): Promise<{ podName: string; address: string }>;
  /** Starts a stopped pod again (rollback, start, reconcile); returns its (possibly new) gateway address. */
  startExistingPod(podName: string, environmentId: string): Promise<{ address: string }>;
  podState(podName: string): Promise<PodState>;
  /** A running pod's gateway address on its environment network; null when it is not running. */
  addressOf(podName: string, environmentId: string): Promise<string | null>;
  /** Probes the gateway from a container on the environment network (`health`: up to `timeoutMs` for startup). */
  probe(request: { environmentId: string; address: string; mode: 'health' | 'platform'; timeoutMs: number; signal: AbortSignal; deploymentId: string; runId?: string | null }): Promise<ProbeResult>;
  /**
   * Probes through the edge from the host (connecting to `127.0.0.1:<port>` with `Host: <hostname>:<port>`, the only
   * Host the edge serves): the production post-switch check and the monitor.
   */
  probeEdge(request: { port: number; hostname: string; mode: 'health' | 'platform'; timeoutMs: number }): Promise<ProbeResult>;
  runSmoke(request: SmokeRequest): Promise<SmokeResult>;
  /** Atomically replaces the edge's upstream file (write, fsync, rename); null empties it (the edge answers 503). */
  switchUpstream(request: { environmentId: string; address: string | null }): Promise<void>;
  stopPod(podName: string): Promise<void>;
  removePod(podName: string): Promise<void>;
  /** This instance's deployment pods, edges and environment networks. */
  listOwned(): Promise<OwnedResources>;
  inspectEdge(environmentId: string): Promise<{ exists: boolean; running: boolean }>;
  /** Recreates a dead edge (A-18) on the same port and hostname; false when it could not. */
  recreateEdge?(environmentId: string, port: number, hostname: string, environment?: EnvironmentKind): Promise<boolean>;
}

export class DeployError extends Error {
  constructor(
    message: string,
    /** True for podman, network or port failures (not the release's fault). */
    readonly infrastructure = true,
  ) {
    super(message);
    this.name = 'DeployError';
  }
}

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const IMAGE_ID_PATTERN = /^sha256:[0-9a-f]{64}$/;
export const ADDRESS_PATTERN = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})$/;

export function podNameFor(deploymentId: string): string {
  if (!UUID_PATTERN.test(deploymentId)) throw new DeployError('The deployment id must be a lowercase uuid.', false);
  return `aico-${deploymentId}`;
}

export function networkNameFor(environmentId: string): string {
  if (!UUID_PATTERN.test(environmentId)) throw new DeployError('The environment id must be a lowercase uuid.', false);
  return `aico-env-${environmentId}`;
}

export function edgeNameFor(environmentId: string): string {
  if (!UUID_PATTERN.test(environmentId)) throw new DeployError('The environment id must be a lowercase uuid.', false);
  return `aico-edge-${environmentId}`;
}

/**
 * The platform scripts (`edge.mjs`, `gateway.mjs`). From src/ in development and tests; a bundled worker passes the
 * directory explicitly (like the project template).
 */
export function deployScriptsDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
}
