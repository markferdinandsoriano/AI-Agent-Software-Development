import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  ADDRESS_PATTERN,
  DEPLOYMENT_LABEL,
  DeployError,
  edgeNameFor,
  ENV_LABEL,
  type EnvironmentKind,
  IMAGE_ID_PATTERN,
  networkNameFor,
  podNameFor,
  RELEASE_LABEL,
  ROLE_LABEL,
  UUID_PATTERN,
} from './deploy-types.ts';
import { CONTAINER_UID, DEFAULT_PODMAN_LIMITS, INSTANCE_LABEL, MANAGED_LABEL, RUN_LABEL } from './podman.ts';

/** The configuration hash an edge was started with (S6-6): a different one means the edge is recreated. */
export const EDGE_CONFIG_LABEL = 'aico.edge-config';

/**
 * Exact argv of every Phase 6 podman call (ADR 0015, REQ-37, REQ-38): argument arrays, never a shell. Every edge, app,
 * gateway, probe and smoke container is rootless, read-only, uid 1000, without capabilities, with no-new-privileges,
 * process, memory, CPU, file and log limits. Only the edge publishes a port, on 127.0.0.1 only; everything else sits
 * on the environment's `--internal` network alone. Environment containers never carry `aico.managed`.
 */

export interface ContainerLimits {
  memory: string;
  cpus: string;
  pidsLimit: number;
}

export const APP_LIMITS: ContainerLimits = { memory: '384m', cpus: '1', pidsLimit: 256 };
export const GATEWAY_LIMITS: ContainerLimits = { memory: '96m', cpus: '0.5', pidsLimit: 64 };
export const EDGE_LIMITS: ContainerLimits = GATEWAY_LIMITS;
/** Probe and smoke containers get the sandbox test step's limits (REQ-37). */
export const PROBE_LIMITS: ContainerLimits = { memory: DEFAULT_PODMAN_LIMITS.memory, cpus: DEFAULT_PODMAN_LIMITS.cpus, pidsLimit: DEFAULT_PODMAN_LIMITS.pidsLimit };
/**
 * The bridge network edges publish from (S6-7): one per worker installation, never the rootless default `podman`
 * network the sandbox's install and audit containers use, so no sandbox container can reach an edge directly.
 */
export function edgePublishNetworkFor(instanceId: string): string {
  assertInstance(instanceId);
  return `aico-edge-publish-${instanceId}`;
}

/** `podman network create` of the publish network: a plain bridge (it must publish), labelled with this instance. */
export function publishNetworkCreateArgs(input: { instanceId: string }): string[] {
  return ['network', 'create', '--label', `${INSTANCE_LABEL}=${input.instanceId}`, '--label', `${ROLE_LABEL}=edge-publish`, edgePublishNetworkFor(input.instanceId)];
}

/** What the edge reads from `config.json` at start (S6-2): its cookie names and the one Host it serves. */
export interface EdgeConfig {
  cookieNames: readonly string[];
  /** `<slug>.localhost`: the environment's own hostname. */
  hostname: string;
  /** The published host port (`http://<hostname>:<port>` is the environment URL). */
  port: number;
}

export const EDGE_HOSTNAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.localhost$/;

/**
 * The hash of everything an edge depends on at start (S6-6): its configuration, the network it publishes from, the
 * published host address, its image and its script. A running edge whose label differs is recreated.
 */
export function edgeConfigHash(input: { config: EdgeConfig; publishNetwork: string; hostIp: string; image: string; edgeScriptSha256: string }): string {
  const canonical = JSON.stringify({
    cookieNames: [...input.config.cookieNames],
    hostname: input.config.hostname,
    port: input.config.port,
    publishNetwork: input.publishNetwork,
    hostIp: input.hostIp,
    image: input.image,
    edgeScriptSha256: input.edgeScriptSha256,
  });
  return createHash('sha256').update(canonical).digest('hex');
}
export const EDGE_CONTAINER_PORT = 8080;
export const APP_PORT = 3000;

const INSTANCE_ID_PATTERN = /^[0-9a-f]{8,64}$/;
const PINNED_IMAGE_PATTERN = /^[a-z0-9][a-z0-9._/:-]{0,200}@sha256:[0-9a-f]{64}$/;
const TAG_PATTERN = /^localhost\/aico\/[a-z0-9][a-z0-9-]{0,80}:[0-9a-z.-]{1,60}$/;

function assertPath(dir: string, what: string): void {
  if (!path.isAbsolute(dir) || dir.includes(':') || dir.includes(',')) throw new DeployError(`The ${what} must be an absolute path without ":" or ",".`, false);
}

function assertInstance(instanceId: string): void {
  if (!INSTANCE_ID_PATTERN.test(instanceId)) throw new DeployError('The instance id must be hex.', false);
}

/** The hardening every deployment container gets (REQ-37). */
export function hardeningArgs(limits: ContainerLimits, options: { tmpfsSize?: string; keepId?: boolean } = {}): string[] {
  return [
    '--read-only',
    '--tmpfs',
    `/tmp:rw,size=${options.tmpfsSize ?? '64m'},nosuid,nodev,noexec`,
    '--user',
    `${CONTAINER_UID}:${CONTAINER_UID}`,
    ...(options.keepId ? [`--userns=keep-id:uid=${CONTAINER_UID},gid=${CONTAINER_UID}`] : []),
    '--cap-drop=all',
    '--security-opt',
    'no-new-privileges',
    `--pids-limit=${limits.pidsLimit}`,
    `--memory=${limits.memory}`,
    `--memory-swap=${limits.memory}`,
    `--cpus=${limits.cpus}`,
    '--ulimit',
    'nofile=4096:4096',
    '--log-opt',
    'max-size=1m',
  ];
}

function labels(input: { environmentId: string; deploymentId?: string; releaseId?: string; instanceId: string; role: string }): string[] {
  return [
    '--label',
    `${ENV_LABEL}=${input.environmentId}`,
    '--label',
    `${DEPLOYMENT_LABEL}=${input.deploymentId ?? ''}`,
    '--label',
    `${RELEASE_LABEL}=${input.releaseId ?? ''}`,
    '--label',
    `${INSTANCE_LABEL}=${input.instanceId}`,
    '--label',
    `${ROLE_LABEL}=${input.role}`,
  ];
}

/** The four environment variables an app, gateway or edge ever gets (REQ-37): never a secret. */
function appEnv(input: { port: number; environment: EnvironmentKind; release: string }): string[] {
  if (!/^[a-z0-9.-]{0,60}$/.test(input.release)) throw new DeployError('Invalid release label.', false);
  return ['-e', `PORT=${input.port}`, '-e', 'NODE_ENV=production', '-e', `AICO_ENVIRONMENT=${input.environment}`, '-e', `AICO_RELEASE=${input.release}`];
}

/**
 * The generated Containerfile (REQ-31): `FROM` the pinned sandbox image by digest, COPY only (root-owned files,
 * read-only to the app user), USER 1000, WORKDIR /app, OCI labels. No RUN, ADD, ENTRYPOINT, CMD, ARG, ENV or ONBUILD;
 * nothing comes from the repository but the copied files.
 */
export function generateContainerfile(input: { baseImage: string; revision: string; version: string; projectId: string }): string {
  if (!PINNED_IMAGE_PATTERN.test(input.baseImage)) throw new DeployError('The base image must be pinned by digest.', false);
  if (!/^[0-9a-f]{40}$/.test(input.revision)) throw new DeployError('Invalid revision.', false);
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$/.test(input.version)) throw new DeployError('Invalid version.', false);
  if (!UUID_PATTERN.test(input.projectId)) throw new DeployError('Invalid project.', false);
  return [
    `FROM ${input.baseImage}`,
    'COPY --chown=0:0 app/ /app/',
    'COPY --chown=0:0 gateway.mjs /aico/gateway.mjs',
    `USER ${CONTAINER_UID}:${CONTAINER_UID}`,
    'WORKDIR /app',
    `LABEL org.opencontainers.image.revision="${input.revision}" org.opencontainers.image.version="${input.version}" aico.project="${input.projectId}"`,
    '',
  ].join('\n');
}

/** `podman build` of an assembled context: no network, never pulling, the image id written to `iidFile`. */
export function buildImageArgs(input: { contextDir: string; tag: string; iidFile: string; instanceId: string }): string[] {
  assertPath(input.contextDir, 'build context');
  assertPath(input.iidFile, 'image id file');
  assertInstance(input.instanceId);
  if (!TAG_PATTERN.test(input.tag)) throw new DeployError('Invalid image tag.', false);
  return [
    'build',
    '--network=none',
    '--pull=never',
    '--iidfile',
    input.iidFile,
    '--label',
    `${INSTANCE_LABEL}=${input.instanceId}`,
    '-f',
    path.join(input.contextDir, 'Containerfile'),
    '-t',
    input.tag,
    input.contextDir,
  ];
}

/** The environment's network: `--internal` (no egress, no route to the host's loopback), isolated from every other. */
export function networkCreateArgs(input: { environmentId: string; instanceId: string }): string[] {
  assertInstance(input.instanceId);
  return ['network', 'create', '--internal', '--label', `${ENV_LABEL}=${input.environmentId}`, '--label', `${INSTANCE_LABEL}=${input.instanceId}`, networkNameFor(input.environmentId)];
}

/**
 * The edge: platform code on the pinned base image, on the environment network and this instance's publish network,
 * publishing 127.0.0.1:<port> only, with its script and its run directory (config and upstream) mounted read-only.
 */
export function edgeRunArgs(input: {
  environmentId: string;
  environment: EnvironmentKind;
  port: number;
  image: string;
  edgeScript: string;
  runDir: string;
  instanceId: string;
  /** edgeConfigHash of what it starts with (S6-6). */
  configHash: string;
}): string[] {
  assertPath(input.edgeScript, 'edge script');
  assertPath(input.runDir, 'environment directory');
  assertInstance(input.instanceId);
  if (!Number.isInteger(input.port) || input.port < 1024 || input.port > 32767) throw new DeployError('Invalid port.', false);
  if (!/^[0-9a-f]{64}$/.test(input.configHash)) throw new DeployError('Invalid edge configuration hash.', false);
  return [
    'run',
    '-d',
    '--name',
    edgeNameFor(input.environmentId),
    ...labels({ environmentId: input.environmentId, instanceId: input.instanceId, role: 'edge' }),
    '--label',
    `${EDGE_CONFIG_LABEL}=${input.configHash}`,
    '--network',
    networkNameFor(input.environmentId),
    '--network',
    edgePublishNetworkFor(input.instanceId),
    '-p',
    `127.0.0.1:${input.port}:${EDGE_CONTAINER_PORT}`,
    // keep-id: its read-only mounts (script, run directory) are the worker user's files; the edge writes nothing.
    ...hardeningArgs(EDGE_LIMITS, { keepId: true }),
    // F3: a minimal init is PID 1 and forwards signals, so node stops at once instead of after the stop timeout.
    '--init',
    '--restart=on-failure:3',
    '--pull=never',
    '-v',
    `${input.edgeScript}:/aico/edge.mjs:ro,nosuid,nodev`,
    '-v',
    `${input.runDir}:/aico/run:ro,nosuid,nodev,noexec`,
    ...appEnv({ port: EDGE_CONTAINER_PORT, environment: input.environment, release: '' }),
    input.image,
    'node',
    '/aico/edge.mjs',
  ];
}

/** The deployment's pod on the environment network (its infra container holds the shared network namespace). */
export function podCreateArgs(input: { deploymentId: string; environmentId: string; releaseId: string; instanceId: string }): string[] {
  assertInstance(input.instanceId);
  return [
    'pod',
    'create',
    '--name',
    podNameFor(input.deploymentId),
    '--network',
    networkNameFor(input.environmentId),
    ...labels({ environmentId: input.environmentId, deploymentId: input.deploymentId, releaseId: input.releaseId, instanceId: input.instanceId, role: 'pod' }),
  ];
}

/** The app (the release's API) or the gateway (the platform script in the same image) inside the pod. */
export function podContainerArgs(input: {
  role: 'app' | 'gateway';
  deploymentId: string;
  environmentId: string;
  environment: EnvironmentKind;
  releaseId: string;
  releaseTag: string;
  imageId: string;
  instanceId: string;
}): string[] {
  assertInstance(input.instanceId);
  if (!IMAGE_ID_PATTERN.test(input.imageId)) throw new DeployError('Deployments use the image id.', false);
  const pod = podNameFor(input.deploymentId);
  const app = input.role === 'app';
  return [
    'run',
    '-d',
    '--pod',
    pod,
    '--name',
    `${pod}-${app ? 'app' : 'gw'}`,
    ...labels({ environmentId: input.environmentId, deploymentId: input.deploymentId, releaseId: input.releaseId, instanceId: input.instanceId, role: input.role }),
    ...hardeningArgs(app ? APP_LIMITS : GATEWAY_LIMITS),
    // F3: node is not PID 1 (which ignores SIGTERM without a handler): `pod stop` takes milliseconds, not its timeout.
    '--init',
    '--restart=on-failure:3',
    '--pull=never',
    ...appEnv({ port: app ? APP_PORT : EDGE_CONTAINER_PORT, environment: input.environment, release: input.releaseTag }),
    input.imageId,
    'node',
    app ? '/app/api/dist/server.js' : '/aico/gateway.mjs',
  ];
}

/** Run-scoped labels for probe and smoke containers (A-7): swept with their run when one exists. */
function scopedLabels(input: { environmentId: string; deploymentId: string; instanceId: string; runId: string | null; role: string }): string[] {
  return [
    ...(input.runId ? ['--label', `${MANAGED_LABEL}=1`, '--label', `${RUN_LABEL}=${input.runId}`] : []),
    '--label',
    `${ENV_LABEL}=${input.environmentId}`,
    '--label',
    `${DEPLOYMENT_LABEL}=${input.deploymentId}`,
    '--label',
    `${INSTANCE_LABEL}=${input.instanceId}`,
    '--label',
    `${ROLE_LABEL}=${input.role}`,
  ];
}

/**
 * The probe script, run with `node --input-type=module -e` (argv: base URL, mode, total ms). `health` retries
 * `/__aico/health` every second until it answers 200 or time is up (2 s per request); `platform` checks GET / (200
 * text/html) and GET /api/health (200 `{"status":"ok"}`). Prints one JSON line per result; exit 0 when every probe passed.
 */
export const PROBE_SCRIPT = [
  'const [base, mode, totalMs] = process.argv.slice(1);',
  'const deadline = Date.now() + Number(totalMs);',
  "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');",
  'const get = async (p) => { const c = new AbortController(); const t = setTimeout(() => c.abort(), 2000);',
  "  try { const r = await fetch(base + p, { signal: c.signal, redirect: 'manual' }); const body = await r.text(); return { status: r.status, type: r.headers.get('content-type') ?? '', body: body.slice(0, 4096) }; }",
  "  catch (e) { return { status: 0, type: '', body: '' }; } finally { clearTimeout(t); } };",
  "if (mode === 'health') { let last = { status: 0 };",
  "  for (;;) { last = await get('/__aico/health'); if (last.status === 200) { out({ probe: 'health', ok: true }); process.exit(0); }",
  '    if (Date.now() > deadline) break; await new Promise((r) => setTimeout(r, 1000)); }',
  "  out({ probe: 'health', ok: false, detail: 'GET /__aico/health answered ' + last.status }); process.exit(1); }",
  "const failures = []; const i = await get('/');",
  "if (!(i.status === 200 && i.type.includes('text/html'))) failures.push({ probe: 'index', detail: 'GET / answered ' + i.status + ' ' + i.type.slice(0, 60) });",
  "const a = await get('/api/health'); let ok = false; try { ok = a.status === 200 && JSON.parse(a.body).status === 'ok'; } catch {}",
  "if (!ok) failures.push({ probe: 'api_health', detail: 'GET /api/health answered ' + a.status });",
  'for (const f of failures) out({ ...f, ok: false });',
  "if (failures.length === 0) out({ probe: 'platform', ok: true });",
  'process.exit(failures.length > 0 ? 1 : 0);',
].join('\n');

/** A short-lived probe container on the environment network (no port, no mount, no network but the internal one). */
export function probeRunArgs(input: {
  containerName: string;
  environmentId: string;
  deploymentId: string;
  address: string;
  mode: 'health' | 'platform';
  totalMs: number;
  image: string;
  instanceId: string;
  runId: string | null;
}): string[] {
  assertInstance(input.instanceId);
  if (!ADDRESS_PATTERN.test(input.address)) throw new DeployError('Invalid gateway address.', false);
  return [
    'run',
    '--rm',
    '--name',
    input.containerName,
    ...scopedLabels({ environmentId: input.environmentId, deploymentId: input.deploymentId, instanceId: input.instanceId, runId: input.runId, role: 'probe' }),
    '--network',
    networkNameFor(input.environmentId),
    ...hardeningArgs(PROBE_LIMITS),
    '--timeout',
    String(Math.ceil(input.totalMs / 1000) + 30),
    '--pull=never',
    input.image,
    'node',
    '--input-type=module',
    '-e',
    PROBE_SCRIPT,
    `http://${input.address}`,
    input.mode,
    String(Math.max(0, Math.round(input.totalMs))),
  ];
}

/**
 * The smoke tests (REQ-50): `npm run smoke` in the release workspace mounted read-only, with only `.aico/` writable (a
 * scratch directory mounted over it), on the environment network only, against the new deployment's gateway. The build
 * sandbox's limits apply (S6-1): memory, CPUs, processes, its /tmp size and its largest file (RLIMIT_FSIZE); the driver
 * also watches the size of the results directory.
 */
export function smokeRunArgs(input: {
  containerName: string;
  environmentId: string;
  deploymentId: string;
  address: string;
  workspaceDir: string;
  resultsDir: string;
  timeoutSeconds: number;
  image: string;
  instanceId: string;
  runId: string;
  /** RLIMIT_FSIZE (WORKER_SANDBOX_MAX_FILE_BYTES; default the sandbox's 512 MiB). */
  maxFileBytes?: number;
}): string[] {
  assertPath(input.workspaceDir, 'workspace');
  assertPath(input.resultsDir, 'results directory');
  assertInstance(input.instanceId);
  if (!ADDRESS_PATTERN.test(input.address)) throw new DeployError('Invalid gateway address.', false);
  const maxFileBytes = input.maxFileBytes ?? DEFAULT_PODMAN_LIMITS.maxFileBytes;
  if (!Number.isInteger(maxFileBytes) || maxFileBytes < 1) throw new DeployError('Invalid file size limit.', false);
  return [
    'run',
    '--rm',
    '--name',
    input.containerName,
    ...scopedLabels({ environmentId: input.environmentId, deploymentId: input.deploymentId, instanceId: input.instanceId, runId: input.runId, role: 'smoke' }),
    '--network',
    networkNameFor(input.environmentId),
    ...hardeningArgs(PROBE_LIMITS, { keepId: true, tmpfsSize: DEFAULT_PODMAN_LIMITS.tmpfsSize }),
    '--ulimit',
    `fsize=${maxFileBytes}:${maxFileBytes}`,
    '--timeout',
    String(input.timeoutSeconds),
    '--pull=never',
    '-v',
    `${input.workspaceDir}:/workspace:ro,nosuid,nodev`,
    '-v',
    `${input.resultsDir}:/workspace/.aico:rw,nosuid,nodev,noexec`,
    '-w',
    '/workspace',
    '-e',
    'HOME=/tmp',
    '-e',
    `SMOKE_BASE_URL=http://${input.address}`,
    '-e',
    'npm_config_cache=/tmp/.npm',
    '-e',
    'npm_config_logs_dir=/tmp/npm-logs',
    '-e',
    'npm_config_update_notifier=false',
    '-e',
    'CI=1',
    '-e',
    'NO_COLOR=1',
    input.image,
    'npm',
    'run',
    'smoke',
  ];
}
