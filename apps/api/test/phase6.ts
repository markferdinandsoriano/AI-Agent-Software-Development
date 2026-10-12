import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { FAKE_OUTPUTS, type FakeScenario, FakeTransport } from '@aico/agent-runtime';
import { deployScriptsDir, FakeDeploymentRunner, type FakeDeployMode, FakeSandboxRunner } from '@aico/execution-sandbox';
import { createLogger } from '@aico/observability';
import { DeploymentLane, DeploymentOperations, Orchestrator, StaticGitProviderResolver } from '@aico/orchestration';
import { DEFAULT_QUALITY_POLICY, DEFAULT_RELEASE_POLICY, type ReleasePolicy } from '@aico/shared';
import { registerEngineeringTeam, registerPlanningTeam, setOrganization, signUp, startProject, testArtifactStore, testPrisma, type TestSession } from './helpers.ts';
import { moveProjectJobs, testGitProvider } from './orchestration.ts';

const logger = createLogger({ name: 'api-test-delivery', level: 'silent' });
const BASE_IMAGE = `docker.io/library/node@sha256:${'e'.repeat(64)}`;
const engineeringRoot = path.join(path.dirname(testArtifactStore.root), 'engineering');

/**
 * Phase 6 test delivery stack: the real orchestrator with the fake transport, the local git provider, the fake sandbox
 * and the fake deployment runner, plus a deployment lane on the API's deploy queue. Ports come from a private range so
 * they never meet the developer's environments (the fake binds nothing).
 */
export interface DeliveryStack {
  runner: FakeDeploymentRunner;
  operations: DeploymentOperations;
  lane: DeploymentLane;
  deployQueue: string;
  maxRunningEnvironments: number;
  /** Runs the project's due work (moved to a private queue first) until nothing is due. */
  drain: (projectId: string, options?: { scenario?: FakeScenario }) => Promise<void>;
}

export function deliveryStack(input: { deployQueue: string; maxRunningEnvironments?: number; portRange?: { from: number; to: number }; mode?: FakeDeployMode }): DeliveryStack {
  const runner = new FakeDeploymentRunner({ mode: input.mode ?? 'healthy' });
  const maxRunningEnvironments = input.maxRunningEnvironments ?? 1000;
  const operations = new DeploymentOperations(testPrisma, testArtifactStore, logger, {
    runner,
    portRange: input.portRange ?? { from: 20900, to: 20999 },
    canBind: async () => true,
    maxRunningEnvironments,
    imageRetention: 3,
    drainMs: 0,
    healthTimeoutMs: 1_000,
  });
  const lane = new DeploymentLane({ prisma: testPrisma, operations, logger, queue: input.deployQueue, workerId: 'api-test-lane', concurrency: 1, pollIntervalMs: 20, maxRunningEnvironments });
  const drain = async (projectId: string, options: { scenario?: FakeScenario } = {}) => {
    const queue = `api-test-${randomUUID()}`;
    await moveProjectJobs(projectId, queue);
    const plan = { ...FAKE_OUTPUTS['engineering_lead.technical_plan'], engineeringTasks: [{ ...FAKE_OUTPUTS['engineering_lead.technical_plan'].engineeringTasks[1]!, dependsOn: [] }] };
    const transport = new FakeTransport({
      scenarios: options.scenario ? { release: options.scenario } : {},
      respond: (request) => (request.outputSchemaId === 'engineering_lead.technical_plan' ? { kind: 'output', output: plan } : { kind: 'fixture' }),
    });
    const orchestrator = new Orchestrator({
      prisma: testPrisma,
      transport,
      artifactStore: testArtifactStore,
      logger,
      queue,
      workerId: 'api-test',
      engineering: { gitProviders: new StaticGitProviderResolver(testGitProvider), sandbox: new FakeSandboxRunner(), workspaceRoot: path.join(engineeringRoot, 'work'), mergePollMs: 20 },
      release: {
        operations,
        baseImage: BASE_IMAGE,
        gatewayScript: path.join(deployScriptsDir(), 'gateway.mjs'),
        maxRunningEnvironments,
        deployQueue: input.deployQueue,
        reviewCallTimeoutMs: 30_000,
        reviewReserveMs: 1_000,
        environmentPollMs: 50,
      },
    });
    await orchestrator.drain();
    // Retries and waits are requeued ahead: make the project's queued jobs due and drain once more.
    await testPrisma.job.updateMany({ where: { queue, status: 'queued' }, data: { runAfter: new Date() } });
    await orchestrator.drain();
  };
  return { runner, operations, lane, deployQueue: input.deployQueue, maxRunningEnvironments, drain };
}

/**
 * A project run through the Phase 6 pipeline: planning, one backend task, then the release task (pull request reviews
 * off so the flow stays short). With the default policy the release reaches production and the project completes.
 */
export async function deliveredProject(
  app: FastifyInstance,
  stack: DeliveryStack,
  options: { policy?: Partial<ReleasePolicy>; session?: TestSession; scenario?: FakeScenario; name?: string } = {},
): Promise<{ owner: TestSession; project: { id: string; rootTaskId: string } }> {
  const owner = options.session ?? (await signUp(app));
  await setOrganization(owner.organizationId, { requirePlanApproval: false, qualityPolicy: { ...DEFAULT_QUALITY_POLICY, securityReview: false, qaReview: false } });
  await testPrisma.organization.update({ where: { id: owner.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY, ...options.policy } } });
  if (!options.session) {
    await registerPlanningTeam(app, owner);
    await registerEngineeringTeam(app, owner);
  }
  const project = await startProject(app, owner, options.name);
  await stack.drain(project.id, options.scenario ? { scenario: options.scenario } : {});
  return { owner, project };
}
