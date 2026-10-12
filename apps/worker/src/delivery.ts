import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArtifactStore } from '@aico/artifact-store';
import type { PrismaClient } from '@aico/database';
import { type DeploymentRunner, FakeDeploymentRunner, PodmanDeploymentRunner, preparePodman } from '@aico/execution-sandbox';
import type { Logger } from '@aico/observability';
import { DeploymentOperations, type ReleaseOptions } from '@aico/orchestration';
import { envPortRange, maxEnvironmentsPerOrganization, type WorkerEnv } from './env.ts';

/** The repository root (src/ in development, dist/ when bundled: both two levels below apps/worker). */
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

/** Placeholder base image of the fake deployment driver (it builds nothing). */
const FAKE_BASE_IMAGE = `docker.io/library/node@sha256:${'0'.repeat(64)}`;

export function deliveryDirectories(env: Pick<WorkerEnv, 'WORKER_ENV_DIR'>): { scriptsDir: string; envDir: string } {
  return {
    // The platform scripts ship with the repository (the bundle does not copy them), like the project template.
    scriptsDir: path.join(repoRoot, 'packages', 'execution-sandbox', 'scripts'),
    envDir: env.WORKER_ENV_DIR ?? path.join(repoRoot, '.data', 'environments'),
  };
}

/**
 * Worker start, Phase 6 (REQ-34, REQ-39, ADR 0015): the deployment runner (podman: base image pinned by digest; fake:
 * tests and e2e), the edge and gateway scripts and the environments directory, or a clear error so the worker refuses to
 * start half-configured.
 */
export async function prepareDelivery(
  env: WorkerEnv,
  input: { prisma: PrismaClient; store: ArtifactStore; logger: Logger; sandboxImage: string | null; instanceId: string },
): Promise<{ operations: DeploymentOperations; release: ReleaseOptions; baseImage: string; runner: DeploymentRunner }> {
  const dirs = deliveryDirectories(env);
  for (const script of ['edge.mjs', 'gateway.mjs']) {
    if (!existsSync(path.join(dirs.scriptsDir, script))) throw new Error(`The platform script ${script} is missing (${dirs.scriptsDir}).`);
  }
  let runner: DeploymentRunner;
  let baseImage = FAKE_BASE_IMAGE;
  if (env.WORKER_DEPLOY_DRIVER === 'podman') {
    baseImage = input.sandboxImage ?? (await preparePodman({ image: env.WORKER_SANDBOX_IMAGE })).image;
    await mkdir(dirs.envDir, { recursive: true, mode: 0o700 });
    runner = new PodmanDeploymentRunner({
      image: baseImage,
      instanceId: input.instanceId,
      envRoot: dirs.envDir,
      scriptsDir: dirs.scriptsDir,
      cookieNames: env.WORKER_PLATFORM_COOKIE_NAMES,
      // S6-1: the smoke container gets the build sandbox's file size limit and disk watchdog.
      maxFileBytes: env.WORKER_SANDBOX_MAX_FILE_BYTES,
      maxResultsBytes: env.WORKER_SANDBOX_MAX_WORKSPACE_BYTES,
      // CR-3: podman's own failure output (command line, host paths) is for the worker's log only.
      onDiagnostic: (diagnostic) => input.logger.warn({ diagnostic }, 'podman failed during a deployment operation'),
    });
  } else {
    runner = new FakeDeploymentRunner({ mode: env.WORKER_FAKE_DEPLOY, nodeEnv: env.NODE_ENV });
  }
  const operations = new DeploymentOperations(input.prisma, input.store, input.logger, {
    runner,
    portRange: envPortRange(env),
    reservedPorts: env.WORKER_RESERVED_PORTS,
    // The fake publishes nothing: a real bind test would only make e2e depend on the host's free ports.
    ...(env.WORKER_DEPLOY_DRIVER === 'fake' ? { canBind: async () => true } : {}),
    maxRunningEnvironments: env.WORKER_MAX_RUNNING_ENVIRONMENTS,
    maxEnvironmentsPerOrganization: maxEnvironmentsPerOrganization(env),
    imageRetention: env.WORKER_RELEASE_IMAGE_RETENTION,
  });
  return {
    operations,
    runner,
    baseImage,
    release: {
      operations,
      baseImage,
      gatewayScript: path.join(dirs.scriptsDir, 'gateway.mjs'),
      maxRunningEnvironments: env.WORKER_MAX_RUNNING_ENVIRONMENTS,
      maxEnvironmentsPerOrganization: maxEnvironmentsPerOrganization(env),
      deployQueue: env.WORKER_DEPLOY_QUEUE,
      reviewCallTimeoutMs: env.WORKER_REVIEW_CALL_TIMEOUT_SECONDS * 1000,
    },
  };
}
