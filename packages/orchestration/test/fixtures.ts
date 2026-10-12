import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FAKE_OUTPUTS, type FakeResponder } from '@aico/agent-runtime';
import { FilesystemArtifactStore } from '@aico/artifact-store';
import type { AgentRole, ModelProvider, Prisma, PrismaClient } from '@aico/database';
import { DEFAULT_RELEASE_POLICY, ROLE_OUTPUT_SCHEMA_IDS, TASK_MAX_ATTEMPTS, taskIdempotencyKey } from '@aico/shared';

/**
 * Test-only builders for orchestration scenarios. They write rows the way the API does
 * (apps/api/src/modules/projects/service.ts) so tests can drive the orchestrator without HTTP.
 */

export function uniqueQueue(label = 'test'): string {
  return `${label}-${randomUUID()}`;
}

export interface AgentSpec {
  role: AgentRole;
  name?: string;
  model?: string;
  enabled?: boolean;
  maxTokensPerRun?: number | null;
  /** Phase 7: `openai` agents default to the gpt-5.6-terra model. */
  provider?: ModelProvider;
}

export async function createAgent(
  prisma: PrismaClient,
  ctx: { organizationId: string; userId: string; departmentId: string },
  spec: AgentSpec,
) {
  const agent = await prisma.agent.create({
    data: {
      organizationId: ctx.organizationId,
      departmentId: ctx.departmentId,
      name: spec.name ?? spec.role,
      role: spec.role,
      enabled: spec.enabled ?? true,
    },
  });
  const version = await prisma.agentConfigVersion.create({
    data: {
      agentId: agent.id,
      organizationId: ctx.organizationId,
      version: 1,
      provider: spec.provider ?? 'anthropic',
      model: spec.model ?? (spec.provider === 'openai' ? 'gpt-5.6-terra' : 'claude-haiku-5-5'),
      systemInstructions: `You are the ${spec.role}.`,
      capabilities: [],
      maxTokensPerRun: spec.maxTokensPerRun ?? null,
      createdById: ctx.userId,
    },
  });
  return prisma.agent.update({ where: { id: agent.id }, data: { currentConfigVersionId: version.id } });
}

export interface OrganizationSpec {
  /** Defaults to false so 2A flows (CEO → BA) run unattended (A-21); approval tests set it to true. */
  requirePlanApproval?: boolean;
  /**
   * Phase 6: the release policy is on (a release task after the technical plan). Defaults to false so Phase 2–5 flows
   * complete after their merges; release tests set it to true (or pass a whole policy).
   */
  release?: boolean | Partial<typeof DEFAULT_RELEASE_POLICY>;
}

export async function createOrganization(prisma: PrismaClient, spec: OrganizationSpec = {}) {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({
    data: {
      name: 'Org',
      slug: `org-${suffix}`,
      requirePlanApproval: spec.requirePlanApproval ?? false,
      releasePolicy: { ...DEFAULT_RELEASE_POLICY, ...(typeof spec.release === 'object' ? spec.release : {}), enabled: typeof spec.release === 'object' ? (spec.release.enabled ?? true) : spec.release === true },
    },
  });
  const user = await prisma.user.create({ data: { email: `owner-${suffix}@example.com`, name: 'Owner', passwordHash: 'x' } });
  await prisma.membership.create({ data: { organizationId: organization.id, userId: user.id, role: 'OWNER' } });
  const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'Company' } });
  return { organizationId: organization.id, userId: user.id, departmentId: department.id };
}

/** A filesystem artifact store in a fresh temporary directory (one per call). */
export function testArtifactStore(): FilesystemArtifactStore {
  return new FilesystemArtifactStore({ root: path.join(mkdtempSync(path.join(tmpdir(), 'aico-artifacts-')), 'artifacts-test') });
}

/**
 * An organization with the planning team: a CEO and (unless `null`) a Business Analyst, a Product Manager and an
 * Engineering Lead (C-9: without the PM and Eng Lead, the Phase 3 fake plan fails the project).
 */
export async function createCompany(
  prisma: PrismaClient,
  options: {
    ceo?: Partial<AgentSpec>;
    ba?: Partial<AgentSpec> | null;
    pm?: Partial<AgentSpec> | null;
    el?: Partial<AgentSpec> | null;
    org?: OrganizationSpec;
  } = {},
) {
  const ctx = await createOrganization(prisma, options.org);
  const ceo = await createAgent(prisma, ctx, { role: 'CEO', ...options.ceo });
  const ba = options.ba === null ? null : await createAgent(prisma, ctx, { role: 'BUSINESS_ANALYST', ...options.ba });
  const pm = options.pm === null ? null : await createAgent(prisma, ctx, { role: 'PRODUCT_MANAGER', ...options.pm });
  const el = options.el === null ? null : await createAgent(prisma, ctx, { role: 'ENGINEERING_LEAD', ...options.el });
  return { ...ctx, ceo, ba, pm, el };
}

/** Same rows as POST /projects: the project, the CEO root task (queued) and its run_task job. */
export async function createProject(
  prisma: PrismaClient | Prisma.TransactionClient,
  input: { organizationId: string; userId: string; ceoId: string; queue: string; name?: string; brief?: string },
) {
  const name = input.name ?? 'Todo app';
  const brief = input.brief ?? 'Build a small todo app.';
  const project = await prisma.project.create({
    data: { organizationId: input.organizationId, name, brief, createdById: input.userId },
  });
  const task = await prisma.task.create({
    data: {
      organizationId: input.organizationId,
      projectId: project.id,
      title: name,
      objective: brief,
      acceptanceCriteria: [],
      assigneeRole: 'CEO',
      assigneeAgentId: input.ceoId,
      status: 'queued',
      outputSchemaId: ROLE_OUTPUT_SCHEMA_IDS.CEO,
      maxAttempts: TASK_MAX_ATTEMPTS,
    },
  });
  const job = await prisma.job.create({
    data: {
      organizationId: input.organizationId,
      queue: input.queue,
      kind: 'run_task',
      payload: { taskId: task.id },
      idempotencyKey: taskIdempotencyKey(task.id),
      maxAttempts: TASK_MAX_ATTEMPTS,
      projectId: project.id,
    },
  });
  return { project, task, job };
}

/** Records API-equivalent cost for an agent today (a finished run of a throwaway project carries the cost record). */
export async function seedSpend(
  prisma: PrismaClient,
  input: { organizationId: string; userId: string; agentId: string; costUsd: string },
) {
  const agent = await prisma.agent.findUniqueOrThrow({ where: { id: input.agentId } });
  const { project, task } = await createProject(prisma, {
    organizationId: input.organizationId,
    userId: input.userId,
    ceoId: input.agentId,
    queue: uniqueQueue('spend'),
  });
  const run = await prisma.agentRun.create({
    data: {
      organizationId: input.organizationId,
      projectId: project.id,
      taskId: task.id,
      agentId: input.agentId,
      agentConfigVersionId: agent.currentConfigVersionId!,
      attempt: 1,
      status: 'succeeded',
      idempotencyKey: taskIdempotencyKey(task.id),
      traceId: '0'.repeat(31) + '1',
      model: 'claude-haiku-5-5',
      transport: 'fake',
    },
  });
  await prisma.costRecord.create({
    data: {
      organizationId: input.organizationId,
      projectId: project.id,
      taskId: task.id,
      runId: run.id,
      agentId: input.agentId,
      agentConfigVersionId: agent.currentConfigVersionId!,
      model: 'claude-haiku-5-5',
      transport: 'fake',
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: input.costUsd,
      costSource: 'transport_reported',
    },
  });
}

/**
 * The fake Eng Lead plan without engineering tasks, so a planning-only project completes (from Phase 5 every role runs,
 * and a plan with no engineering task gets no test plan task either). For tests whose subject is planning.
 */
export const PLANNING_ONLY_TECHNICAL_PLAN = { ...FAKE_OUTPUTS['engineering_lead.technical_plan'], engineeringTasks: [] };

/** Wraps a responder: the Eng Lead's fixture reply becomes PLANNING_ONLY_TECHNICAL_PLAN. */
export function planningOnly(respond: FakeResponder = () => ({ kind: 'fixture' })): FakeResponder {
  return (request, callIndex) => {
    const reply = respond(request, callIndex);
    if (request.outputSchemaId === 'engineering_lead.technical_plan' && reply.kind === 'fixture') {
      return { ...reply, kind: 'output', output: PLANNING_ONLY_TECHNICAL_PLAN };
    }
    return reply;
  };
}
