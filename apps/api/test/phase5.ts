import type { FastifyInstance } from 'fastify';
import { FAKE_OUTPUTS, type FakeResponder, type FakeScenario, FakeTransport } from '@aico/agent-runtime';
import { registerEngineeringTeam, registerPlanningTeam, setOrganization, signUp, startProject, testPrisma, type TestSession } from './helpers.ts';
import { runEngineeringWork } from './orchestration.ts';

/**
 * A project whose backend task (`api`) ran through the Phase 5 quality gate on the fake transport, with a scenario
 * (e.g. `exhaust` → a pending quality_gate approval with a blocking defect).
 */
export async function gatedProject(
  app: FastifyInstance,
  options: { scenario?: FakeScenario; respond?: FakeResponder; session?: TestSession } = {},
): Promise<{ owner: TestSession; project: { id: string }; apiTaskId: string; pullRequestId: string }> {
  const owner = options.session ?? (await signUp(app));
  await setOrganization(owner.organizationId, { requirePlanApproval: false });
  await registerPlanningTeam(app, owner);
  await registerEngineeringTeam(app, owner);
  const project = await startProject(app, owner);
  const plan = { ...FAKE_OUTPUTS['engineering_lead.technical_plan'], engineeringTasks: [{ ...FAKE_OUTPUTS['engineering_lead.technical_plan'].engineeringTasks[1]!, dependsOn: [] }] };
  const transport = new FakeTransport({
    scenarios: options.scenario ? { api: options.scenario } : {},
    respond: (request, i) => (request.outputSchemaId === 'engineering_lead.technical_plan' ? { kind: 'output', output: plan } : (options.respond?.(request, i) ?? { kind: 'fixture' })),
  });
  await runEngineeringWork(project.id, { transport });
  const api = await testPrisma.task.findFirstOrThrow({ where: { projectId: project.id, delegationKey: 'api' } });
  const pr = await testPrisma.pullRequest.findFirstOrThrow({ where: { taskId: api.id }, orderBy: { createdAt: 'desc' } });
  return { owner, project, apiTaskId: api.id, pullRequestId: pr.id };
}
