import type { Prisma } from '@aico/database';
import type { Agent, AgentConfigVersion } from '@aico/shared';

const createdBy = { createdBy: { select: { id: true, name: true } } } as const;
export const configVersionInclude = createdBy;
export const agentInclude = {
  department: { select: { id: true, name: true } },
  currentConfigVersion: { include: createdBy },
} as const;

type ConfigVersionRow = Prisma.AgentConfigVersionGetPayload<{ include: typeof configVersionInclude }>;
type AgentRow = Prisma.AgentGetPayload<{ include: typeof agentInclude }>;

export function toConfigVersion(row: ConfigVersionRow): AgentConfigVersion {
  return {
    id: row.id,
    agentId: row.agentId,
    version: row.version,
    provider: row.provider,
    model: row.model,
    systemInstructions: row.systemInstructions,
    capabilities: row.capabilities,
    skills: row.skills,
    maxTokensPerRun: row.maxTokensPerRun,
    dailyCostLimitUsd: row.dailyCostLimitUsd === null ? null : row.dailyCostLimitUsd.toFixed(2),
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
  };
}

export function toAgent(row: AgentRow): Agent {
  if (!row.currentConfigVersion) throw new Error(`Agent ${row.id} has no current configuration version`);
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    enabled: row.enabled,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    suspendedAt: row.suspendedAt?.toISOString() ?? null,
    suspendedReason: row.suspendedReason,
    department: row.department,
    currentConfig: toConfigVersion(row.currentConfigVersion),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
