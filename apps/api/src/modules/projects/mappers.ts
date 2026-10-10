import { Prisma } from '@aico/database';
import type { ProjectAgentRef, ProjectDetail, ProjectRun, ProjectSummary, ProjectTask, StorageFailure } from '@aico/shared';

export const ZERO_USD = '0.000000';

/** Money is summed as Decimal and serialized with exactly six places. */
export function formatUsd(value: Prisma.Decimal | null | undefined): string {
  return (value ?? new Prisma.Decimal(0)).toFixed(6);
}

export const agentRefSelect = {
  id: true,
  name: true,
  role: true,
  enabled: true,
  archivedAt: true,
  suspendedAt: true,
} as const;
type AgentRefRow = Prisma.AgentGetPayload<{ select: typeof agentRefSelect }>;

const userRef = { select: { id: true, name: true } } as const;
export const projectInclude = { createdBy: userRef, pausedBy: userRef, cancelledBy: userRef } as const;
/** Outputs are never loaded for the detail (REQ-21): they are served by GET /projects/:id/tasks/:taskId/output. */
export const taskOmit = { output: true, artifactInputIds: true } as const;
export const taskInclude = {
  assignee: { select: agentRefSelect },
  dependencies: { select: { dependsOnTaskId: true }, orderBy: { dependsOnTaskId: 'asc' } },
  artifacts: { select: { id: true, kind: true, version: true, title: true }, orderBy: { version: 'asc' } },
} as const;

/** Which storage failure a `storage_error` run had: an unreadable input is final, a failed write is retried. */
export function storageFailureOf(row: { failureCategory: string | null; retryable: boolean | null }): StorageFailure {
  if (row.failureCategory !== 'storage_error') return null;
  return row.retryable ? 'write_failed' : 'input_integrity';
}
export const runInclude = {
  agent: { select: agentRefSelect },
  agentConfigVersion: { select: { version: true } },
} as const;

type ProjectRow = Prisma.ProjectGetPayload<{ include: typeof projectInclude }>;
type TaskRow = Prisma.TaskGetPayload<{ include: typeof taskInclude; omit: typeof taskOmit }>;
type RunRow = Prisma.AgentRunGetPayload<{ include: typeof runInclude }>;

export interface RunUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: Prisma.Decimal;
}

export const EMPTY_USAGE: RunUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: new Prisma.Decimal(0),
};

export function toAgentRef(row: AgentRefRow): ProjectAgentRef {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    archived: row.archivedAt !== null,
    enabled: row.enabled,
    suspended: row.suspendedAt !== null,
  };
}

export function toProjectSummary(
  row: Pick<ProjectRow, 'id' | 'name' | 'status' | 'createdAt' | 'updatedAt'>,
  totalCostUsd: string,
): ProjectSummary {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    totalCostUsd,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toTask(row: TaskRow): ProjectTask {
  return {
    id: row.id,
    parentTaskId: row.parentTaskId,
    title: row.title,
    objective: row.objective,
    acceptanceCriteria: row.acceptanceCriteria,
    assigneeRole: row.assigneeRole,
    assignee: row.assignee ? toAgentRef(row.assignee) : null,
    createdByAgentId: row.createdByAgentId,
    delegationKey: row.delegationKey,
    dependsOnTaskIds: row.dependencies.map((d) => d.dependsOnTaskId),
    status: row.status,
    blockedReason: row.blockedReason,
    outputSchemaId: row.outputSchemaId as ProjectTask['outputSchemaId'],
    // A succeeded task always carries its accepted (validated) output; nothing else ever exposes one.
    hasOutput: row.status === 'succeeded' && row.outputSchemaId !== null,
    artifacts: row.artifacts,
    traceIds: row.traceIds,
    estimate: row.estimate as ProjectTask['estimate'],
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

function toRun(row: RunRow, usage: RunUsage): ProjectRun {
  return {
    id: row.id,
    taskId: row.taskId,
    agent: toAgentRef(row.agent),
    agentConfigVersionId: row.agentConfigVersionId,
    configVersion: row.agentConfigVersion.version,
    model: row.model,
    transport: row.transport as ProjectRun['transport'],
    attempt: row.attempt,
    status: row.status,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    costUsd: formatUsd(usage.costUsd),
    failureCategory: row.failureCategory,
    failureMessage: row.failureMessage,
    storageFailure: storageFailureOf(row),
    retryable: row.retryable,
    costUnknown: row.costUnknown,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Root task first, then the rest in creation (id) order. */
function orderTasks(rows: TaskRow[]): TaskRow[] {
  const roots = rows.filter((t) => t.parentTaskId === null);
  const others = rows.filter((t) => t.parentTaskId !== null);
  return [...roots, ...others];
}

export function toProjectDetail(
  project: ProjectRow,
  tasks: TaskRow[],
  runs: RunRow[],
  usageByRun: Map<string, RunUsage>,
  pendingApprovalId: string | null,
): ProjectDetail {
  const totals = { ...EMPTY_USAGE };
  const mappedRuns = runs.map((run) => {
    const usage = usageByRun.get(run.id) ?? EMPTY_USAGE;
    totals.inputTokens += usage.inputTokens;
    totals.outputTokens += usage.outputTokens;
    totals.cacheReadTokens += usage.cacheReadTokens;
    totals.cacheWriteTokens += usage.cacheWriteTokens;
    totals.costUsd = totals.costUsd.plus(usage.costUsd);
    return toRun(run, usage);
  });
  const costUsd = formatUsd(totals.costUsd);
  return {
    ...toProjectSummary(project, costUsd),
    brief: project.brief,
    createdBy: project.createdBy,
    completedAt: project.completedAt?.toISOString() ?? null,
    pausedAt: project.pausedAt?.toISOString() ?? null,
    pausedBy: project.pausedBy,
    pausedReason: project.pausedReason,
    cancelledAt: project.cancelledAt?.toISOString() ?? null,
    cancelledBy: project.cancelledBy,
    pendingApprovalId,
    tasks: orderTasks(tasks).map(toTask),
    runs: mappedRuns,
    totals: {
      runCount: runs.length,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      cacheReadTokens: totals.cacheReadTokens,
      cacheWriteTokens: totals.cacheWriteTokens,
      costUsd,
    },
  };
}
