import type { Prisma, PrismaClient } from '@aico/database';
import {
  AGENT_ROLE_LABELS,
  type Agent,
  type AgentConfigInput,
  type AgentConfigVersion,
  type AgentListQuery,
  type AgentRole,
  AUDIT_ACTIONS,
  isProviderSupportedForRole,
  MODEL_PROVIDER_LABELS,
  type ModelProvider,
  type ConfigVersionInput,
  type CreateAgentBody,
  type UpdateAgentBody,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { AppError, conflict, notFound } from '../../lib/errors.ts';
import { lockAgent, lockOrganization } from '../../lib/locks.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { agentInclude, configVersionInclude, toAgent, toConfigVersion } from './mappers.ts';

const ARCHIVED_MESSAGE = 'This agent is archived and can no longer be changed.';

function configData(config: AgentConfigInput) {
  return {
    provider: config.provider,
    model: config.model,
    systemInstructions: config.systemInstructions,
    capabilities: config.capabilities,
    skills: config.skills,
    maxTokensPerRun: config.maxTokensPerRun,
  };
}

/**
 * Phase 7 (master decision on UX Q-1): a role whose every task needs a workspace cannot run on a provider without
 * workspace modes (Codex for FRONTEND, BACKEND, SECURITY): 422 PROVIDER_ROLE_UNSUPPORTED.
 */
function assertProviderSupportsRole(provider: ModelProvider, role: AgentRole): void {
  if (isProviderSupportedForRole(provider, role)) return;
  throw new AppError(
    422,
    'PROVIDER_ROLE_UNSUPPORTED',
    `${AGENT_ROLE_LABELS[role]} agents can't run on ${MODEL_PROVIDER_LABELS[provider]} yet: its sandbox isn't confined to the project on this computer. Choose a Claude model.`,
    { provider, role },
  );
}

async function assertDepartmentInOrg(tx: Prisma.TransactionClient, ctx: OrgContext, departmentId: string): Promise<void> {
  const department = await tx.department.findFirst({
    where: { id: departmentId, organizationId: ctx.organizationId },
    select: { id: true },
  });
  if (!department) throw notFound('Department');
}

async function loadAgent(db: Prisma.TransactionClient, ctx: OrgContext, id: string): Promise<Agent> {
  const row = await db.agent.findFirst({ where: { id, organizationId: ctx.organizationId }, include: agentInclude });
  if (!row) throw notFound('Agent');
  return toAgent(row);
}

export async function listAgents(prisma: PrismaClient, ctx: OrgContext, query: AgentListQuery) {
  const rows = await prisma.agent.findMany({
    where: {
      organizationId: ctx.organizationId,
      archivedAt: null,
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.cursor ? { id: { gt: query.cursor } } : {}),
    },
    include: agentInclude,
    orderBy: { id: 'asc' },
    take: query.limit + 1,
  });
  const page = toPage(rows, query.limit);
  return { items: page.items.map(toAgent), nextCursor: page.nextCursor };
}

export function getAgent(prisma: PrismaClient, ctx: OrgContext, id: string): Promise<Agent> {
  return loadAgent(prisma, ctx, id);
}

export async function createAgent(
  prisma: PrismaClient,
  ctx: OrgContext,
  body: CreateAgentBody,
  ip: string | null,
): Promise<Agent> {
  return prisma.$transaction(async (tx) => {
    assertProviderSupportsRole(body.config.provider, body.role);
    await lockOrganization(tx, ctx.organizationId);
    await assertDepartmentInOrg(tx, ctx, body.departmentId);
    if (body.role === 'CEO') {
      const existingCeo = await tx.agent.findFirst({
        where: { organizationId: ctx.organizationId, role: 'CEO', archivedAt: null },
        select: { id: true },
      });
      if (existingCeo) throw conflict('This organization already has a CEO agent.');
    }
    const agent = await tx.agent.create({
      data: {
        organizationId: ctx.organizationId,
        departmentId: body.departmentId,
        name: body.name,
        role: body.role,
        enabled: body.enabled,
      },
    });
    const version = await tx.agentConfigVersion.create({
      data: {
        agentId: agent.id,
        organizationId: ctx.organizationId,
        version: 1,
        createdById: ctx.userId,
        ...configData(body.config),
      },
    });
    await tx.agent.update({ where: { id: agent.id }, data: { currentConfigVersionId: version.id } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.AGENT_CREATED,
      targetType: 'agent',
      targetId: agent.id,
      metadata: { name: agent.name, role: agent.role, version: 1 },
      ip,
    });
    return loadAgent(tx, ctx, agent.id);
  });
}

export async function updateAgent(
  prisma: PrismaClient,
  ctx: OrgContext,
  id: string,
  body: UpdateAgentBody,
  ip: string | null,
): Promise<Agent> {
  return prisma.$transaction(async (tx) => {
    if (body.departmentId) await lockOrganization(tx, ctx.organizationId);
    if (!(await lockAgent(tx, ctx.organizationId, id))) throw notFound('Agent');
    if (body.departmentId) await assertDepartmentInOrg(tx, ctx, body.departmentId);
    const current = await tx.agent.findFirstOrThrow({
      where: { id, organizationId: ctx.organizationId },
      select: { name: true, departmentId: true, enabled: true, archivedAt: true, suspendedAt: true },
    });
    if (current.archivedAt) throw conflict(ARCHIVED_MESSAGE);
    const changes: Partial<Pick<UpdateAgentBody, 'name' | 'departmentId' | 'enabled'>> = {};
    if (body.name !== undefined && body.name !== current.name) changes.name = body.name;
    if (body.departmentId !== undefined && body.departmentId !== current.departmentId) {
      changes.departmentId = body.departmentId;
    }
    if (body.enabled !== undefined && body.enabled !== current.enabled) changes.enabled = body.enabled;
    // Re-enabling is how an admin lifts a budget suspension (suspension always sets enabled=false).
    const clearsSuspension = body.enabled === true && current.suspendedAt !== null;
    const changedFields: string[] = [...Object.keys(changes), ...(clearsSuspension ? ['suspended'] : [])];
    if (changedFields.length === 0) return loadAgent(tx, ctx, id);

    await tx.agent.update({
      where: { id },
      data: { ...changes, ...(clearsSuspension ? { suspendedAt: null, suspendedReason: null } : {}) },
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.AGENT_UPDATED,
      targetType: 'agent',
      targetId: id,
      metadata: { changedFields, ...changes },
      ip,
    });
    return loadAgent(tx, ctx, id);
  });
}

/** DELETE archives: history (config versions, runs, costs) stays reproducible. Idempotent. */
export async function archiveAgent(prisma: PrismaClient, ctx: OrgContext, id: string, ip: string | null): Promise<void> {
  await prisma.$transaction(async (tx) => {
    if (!(await lockAgent(tx, ctx.organizationId, id))) throw notFound('Agent');
    const agent = await tx.agent.findFirstOrThrow({
      where: { id, organizationId: ctx.organizationId },
      select: { name: true, role: true, archivedAt: true },
    });
    if (agent.archivedAt) return;
    await tx.agent.update({ where: { id }, data: { archivedAt: new Date() } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.AGENT_ARCHIVED,
      targetType: 'agent',
      targetId: id,
      metadata: { name: agent.name, role: agent.role },
      ip,
    });
  });
}

export async function listConfigVersions(
  prisma: PrismaClient,
  ctx: OrgContext,
  agentId: string,
): Promise<AgentConfigVersion[]> {
  await loadAgent(prisma, ctx, agentId);
  const rows = await prisma.agentConfigVersion.findMany({
    where: { agentId, organizationId: ctx.organizationId },
    include: configVersionInclude,
    orderBy: { version: 'desc' },
  });
  return rows.map(toConfigVersion);
}

export async function createConfigVersion(
  prisma: PrismaClient,
  ctx: OrgContext,
  agentId: string,
  config: ConfigVersionInput,
  ip: string | null,
): Promise<AgentConfigVersion> {
  return prisma.$transaction(async (tx) => {
    if (!(await lockAgent(tx, ctx.organizationId, agentId))) throw notFound('Agent');
    const agent = await tx.agent.findFirstOrThrow({ where: { id: agentId }, select: { archivedAt: true, role: true } });
    if (agent.archivedAt) throw conflict(ARCHIVED_MESSAGE);
    assertProviderSupportsRole(config.provider, agent.role);
    // Read under the agent lock: the previous version is the latest one, and its skills carry over when omitted.
    const latest = await tx.agentConfigVersion.findFirst({
      where: { agentId, organizationId: ctx.organizationId },
      orderBy: { version: 'desc' },
      select: { version: true, skills: true },
    });
    const version = (latest?.version ?? 0) + 1;
    const skills = config.skills ?? latest?.skills ?? [];
    const row = await tx.agentConfigVersion.create({
      data: { agentId, organizationId: ctx.organizationId, version, createdById: ctx.userId, ...configData({ ...config, skills }) },
      include: configVersionInclude,
    });
    await tx.agent.update({ where: { id: agentId }, data: { currentConfigVersionId: row.id } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.AGENT_CONFIG_VERSION_CREATED,
      targetType: 'agent_config_version',
      targetId: row.id,
      metadata: { agentId, version },
      ip,
    });
    return toConfigVersion(row);
  });
}
