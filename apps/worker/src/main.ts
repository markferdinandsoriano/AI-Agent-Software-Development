import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createPrismaClient } from '@aico/database';
import { createLogger } from '@aico/observability';
import { parseCredentialKey } from '@aico/git-provider';
import { DeploymentLane, HealthMonitor, Orchestrator, reconcileEnvironments, RepositoryLane } from '@aico/orchestration';
import { prepareDelivery } from './delivery.ts';
import { codexIoMaxAgeMs, createGitProviderRegistry, engineeringDirectories, prepareEngineering, sandboxCapacityWarning, startLeftoverSweep, sweepCodexIo, sweepContainers, sweepWorkspaces } from './engineering.ts';
import { createBoardAdapterRegistry } from './boards/registry.ts';
import { assertWorkerCredentialKey } from './git-registry.ts';
import { codexIoDir, defaultOrganizationRunCap, deprecatedConfigWarnings, type WorkerEnv, loadWorkerEnv, maxEnvironmentsPerOrganization, mcpOAuthRedirectUri, workerPoolSize } from './env.ts';
import { type HealthServer, startHealthServer } from './health.ts';
import { IntegrationsLane } from './integrations/lane.ts';
import { createWorkerArtifactStore } from './store.ts';
import { cliVersionWarnings, createCodexRateLimitReader, createTransports, detectCliVersions, readCodexWindowsAtStart, transportWarning, windowRecorder } from './transport.ts';
import { Worker } from './worker.ts';

// Local development convenience: load the repo-root .env without overriding variables already set.
const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (!process.env.WORKER_SKIP_DOTENV && existsSync(envFile)) process.loadEnvFile(envFile);

let env: WorkerEnv;
try {
  env = loadWorkerEnv();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}

// REQ-17: the artifact store root must exist or be creatable, and writable, before any run starts.
const artifactStore = createWorkerArtifactStore(env);
try {
  await artifactStore.checkWritable();
} catch (error) {
  process.stderr.write(`Artifact store unavailable: ${error instanceof Error ? error.message : String(error)} Check ARTIFACT_STORE_DIR (${artifactStore.root}).\n`);
  process.exit(1);
}

const logger = createLogger({ name: 'worker', level: env.LOG_LEVEL });

const prisma = createPrismaClient(env.DATABASE_URL, { poolSize: workerPoolSize(env) });

// ADR 0020 (REQ-9): in production, no start without the credentials key while organizations have GitHub connections.
try {
  await assertWorkerCredentialKey(env, parseCredentialKey(env.GIT_CREDENTIALS_KEY, env.GIT_CREDENTIALS_KEY_VERSION), () => prisma.gitHubConnection.count());
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
}

// Phase 4 (REQ-13): git providers, sandbox (podman present, image pinned by digest) and directories, or refuse to start.
let engineering: Awaited<ReturnType<typeof prepareEngineering>>;
try {
  engineering = await prepareEngineering(env, { prisma, logger });
} catch (error) {
  process.stderr.write(`Engineering runs unavailable: ${error instanceof Error ? error.message : String(error)}\n`);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
}

// Phase 6 (REQ-34, REQ-39): the deployment runner, the platform scripts and the environments directory.
let delivery: Awaited<ReturnType<typeof prepareDelivery>>;
try {
  delivery = await prepareDelivery(env, { prisma, store: artifactStore, logger, sandboxImage: engineering.sandboxImage, instanceId: engineering.instanceId });
} catch (error) {
  process.stderr.write(`Releases unavailable: ${error instanceof Error ? error.message : String(error)}\n`);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
}
const workerId = `${hostname()}:${process.pid}`;
for (const message of deprecatedConfigWarnings(process.env)) logger.warn(message);
// REQ-29: the CLI versions (stored with every window observation) and a warning per missing or unverified CLI.
const cliVersions = env.WORKER_MODEL_TRANSPORT === 'cli' ? await detectCliVersions(env) : { claude: null, codex: null };
if (env.WORKER_MODEL_TRANSPORT === 'cli') for (const message of cliVersionWarnings(cliVersions, env.WORKER_CODEX_ALLOW_UNVERIFIED_VERSION)) logger.warn(cliVersions, message);
const onWindows = windowRecorder(prisma, logger);
// REAL-1: Codex windows are read from `codex app-server` (no model call) after each Codex call and once now.
const codexRateLimits = createCodexRateLimitReader(env, { versions: cliVersions, logger });
const transport = createTransports(env, { onWindows, versions: cliVersions, logger, codexRateLimits });
// CR-11: aborted when the worker starts shutting down, so the startup read never holds the shutdown up.
const shuttingDown = new AbortController();
if (env.WORKER_MODEL_TRANSPORT === 'cli') void readCodexWindowsAtStart(codexRateLimits, onWindows, shuttingDown.signal);
const orchestrator = new Orchestrator({
  prisma,
  transport,
  artifactStore,
  logger,
  queue: env.WORKER_QUEUE,
  workerId,
  runTimeoutMs: env.WORKER_RUN_TIMEOUT_SECONDS * 1000,
  planningRunTimeoutMs: env.WORKER_PLANNING_RUN_TIMEOUT_SECONDS * 1000,
  codingRunTimeoutMs: env.WORKER_CODING_RUN_TIMEOUT_SECONDS * 1000,
  engineering: engineering.options,
  // The bundle does not carry the template: describe the one in the repository (as the git provider uses).
  projectTemplateDir: engineeringDirectories(env).templateDir,
  heartbeatMs: env.WORKER_HEARTBEAT_MS,
  // S6-3: an organization without its own run cap gets half the worker (rounded up).
  defaultOrganizationRunCap: defaultOrganizationRunCap(env),
  release: delivery.release,
  releaseRunTimeoutMs: env.WORKER_RELEASE_RUN_TIMEOUT_SECONDS * 1000,
});
const worker = new Worker({ orchestrator, concurrency: env.WORKER_CONCURRENCY, pollIntervalMs: env.WORKER_POLL_INTERVAL_MS, logger });
// REQ-79: the deployments lane, a second poll loop outside the run caps; REQ-82: the health monitor.
const lane = new DeploymentLane({
  prisma,
  operations: delivery.operations,
  logger,
  queue: env.WORKER_DEPLOY_QUEUE,
  workerId,
  concurrency: env.WORKER_DEPLOY_CONCURRENCY,
  pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
  maxRunningEnvironments: env.WORKER_MAX_RUNNING_ENVIRONMENTS,
  maxEnvironmentsPerOrganization: maxEnvironmentsPerOrganization(env),
});
// ADR 0019 (REQ-42): the integrations lane, a third poll loop for MCP and OAuth jobs. Without the credential key
// (allowed outside production, REQ-41) it does not run: nothing could open a stored credential.
const integrations = env.integrationCredentialKeys
  ? new IntegrationsLane({
      context: {
        prisma,
        keys: env.integrationCredentialKeys,
        logger,
        queue: env.WORKER_INTEGRATIONS_QUEUE,
        allowLoopback: env.WORKER_MCP_ALLOW_LOOPBACK,
        redirectUri: mcpOAuthRedirectUri(env),
        registry: createBoardAdapterRegistry(),
      },
      workerId,
      concurrency: env.WORKER_INTEGRATIONS_CONCURRENCY,
      pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
    })
  : null;

// ADR 0020 (C-3): the repository lane (link and retarget jobs), its own queue, claim and reaper.
const repositoryLane = new RepositoryLane({
  prisma,
  // F3: the lane's providers give each GitHub request 10 s; the pipeline's (engineering.registry) 30 s.
  gitProviders: createGitProviderRegistry(env, { prisma, logger }, 'lane'),
  logger,
  queue: env.WORKER_REPOSITORY_QUEUE,
  workerId,
  concurrency: env.WORKER_REPOSITORY_CONCURRENCY,
  pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
});
const monitor = new HealthMonitor({ prisma, operations: delivery.operations, logger, intervalMs: env.WORKER_ENV_HEALTH_INTERVAL_MS, store: artifactStore });
let health: HealthServer | undefined;
let leftoverSweep: ReturnType<typeof startLeftoverSweep> | undefined;
let stopping = false;

async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  shuttingDown.abort();
  setTimeout(() => process.exit(1), 20_000).unref();
  logger.info({ signal }, 'Shutting down');
  let exitCode = 0;
  try {
    // Aborting in-flight runs kills their containers (podman kill, rm -f) and deletes their workspaces.
    await leftoverSweep?.stop();
    await monitor.stop();
    // An operation in flight finishes (REQ-85): the lane stops claiming and waits for it.
    await Promise.all([worker.stop(), lane.stop(), repositoryLane.stop(), integrations?.stop()]);
    if (env.WORKER_SANDBOX_DRIVER === 'podman') await sweepContainers(prisma, engineering.instanceId).catch(() => undefined);
    await health?.close();
  } catch (error) {
    exitCode = 1;
    logger.error({ err: error }, 'Error while stopping');
  } finally {
    await prisma.$disconnect().catch(() => {
      exitCode = 1;
    });
    process.exit(exitCode);
  }
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  // Leftovers of a crash (REQ-13, REQ-14): containers and workspaces whose run is not running.
  const containers = env.WORKER_SANDBOX_DRIVER === 'podman' ? await sweepContainers(prisma, engineering.instanceId) : [];
  const workspaces = await sweepWorkspaces(prisma, engineering.options.workspaceRoot);
  // CR-6: per-call Codex I/O directories a crash left behind (they hold model output).
  const codexIo = { dir: codexIoDir(env), maxAgeMs: codexIoMaxAgeMs(env) };
  const codexLeftovers = await sweepCodexIo(codexIo.dir, codexIo.maxAgeMs);
  if (containers.length + workspaces.length + codexLeftovers.length > 0) {
    logger.warn({ containers: containers.length, workspaces: workspaces.length, codexIo: codexLeftovers.length }, 'Removed leftovers of stopped runs');
  }
  // REQ-81: before both loops start, environments are reconciled with the database (podman: real pods and edges).
  if (env.WORKER_DEPLOY_DRIVER === 'podman') await reconcileEnvironments({ prisma, operations: delivery.operations, logger, deployQueue: env.WORKER_DEPLOY_QUEUE });
  worker.start();
  lane.start();
  repositoryLane.start();
  integrations?.start();
  if (!integrations) logger.warn({ variable: 'INTEGRATION_CREDENTIALS_KEY' }, 'MCP connections are off: set INTEGRATION_CREDENTIALS_KEY to run the integrations lane');
  monitor.start();
  // While running (QA-1): leftovers of runs reaped after their worker stopped, every 10 minutes.
  leftoverSweep = startLeftoverSweep({
    prisma,
    workspaceRoot: engineering.options.workspaceRoot,
    instanceId: env.WORKER_SANDBOX_DRIVER === 'podman' ? engineering.instanceId : null,
    logger,
    codexIo,
  });
  if (env.WORKER_HEALTH_PORT !== undefined) {
    health = await startHealthServer({ worker, host: env.WORKER_HEALTH_HOST, port: env.WORKER_HEALTH_PORT });
  }
  const capacity = sandboxCapacityWarning(env);
  if (capacity) logger.warn({ concurrency: env.WORKER_SANDBOX_CONCURRENCY }, capacity);
  const warning = transportWarning(env);
  if (warning) logger.warn({ transport: env.WORKER_MODEL_TRANSPORT }, warning);
  logger.info(
    {
      transport: env.WORKER_MODEL_TRANSPORT,
      cliVersions,
      queue: env.WORKER_QUEUE,
      concurrency: env.WORKER_CONCURRENCY,
      healthPort: health?.port ?? null,
      sandbox: env.WORKER_SANDBOX_DRIVER,
      sandboxImage: engineering.sandboxImage,
      // ADR 0020 (C-24): providers are per organization; the env GitHub configuration is a deprecated fallback.
      gitProvider: 'per-organization',
      githubEnvFallback: env.WORKER_GIT_PROVIDER === 'github',
      credentialsKey: env.GIT_CREDENTIALS_KEY !== undefined,
      repositoryQueue: env.WORKER_REPOSITORY_QUEUE,
      repositoryConcurrency: env.WORKER_REPOSITORY_CONCURRENCY,
      deployDriver: env.WORKER_DEPLOY_DRIVER,
      deployQueue: env.WORKER_DEPLOY_QUEUE,
      deployConcurrency: env.WORKER_DEPLOY_CONCURRENCY,
      envPortRange: env.WORKER_ENV_PORT_RANGE,
      maxRunningEnvironments: env.WORKER_MAX_RUNNING_ENVIRONMENTS,
      maxEnvironmentsPerOrganization: maxEnvironmentsPerOrganization(env),
      defaultOrganizationRunCap: defaultOrganizationRunCap(env),
      integrationsQueue: integrations ? env.WORKER_INTEGRATIONS_QUEUE : null,
      integrationsConcurrency: integrations ? env.WORKER_INTEGRATIONS_CONCURRENCY : null,
    },
    'Worker started',
  );
} catch (error) {
  process.stderr.write(`Failed to start: ${error instanceof Error ? error.message : String(error)}\n`);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
}
