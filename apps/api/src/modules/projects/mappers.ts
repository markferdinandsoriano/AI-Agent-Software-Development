import { Prisma } from '@aico/database';
import {
  GITHUB_PERMISSIONS,
  githubStatusDetailSchema,
  INCOMPATIBLE_REASONS,
  type IncompatibleReason,
  type GitHubPermission,
  RUN_FAILURE_REASONS,
  type RunFailureReason,
  type ApprovalKind,
  type EngineeringRunFields,
  type GuardrailReasonCode,
  GUARDRAIL_REASON_CODES,
  type PendingApproval,
  type ProjectAgentRef,
  type ProjectDetail,
  type ProjectSource,
  type ProjectRun,
  type ProjectSummary,
  type ProjectTask,
  type RunFailureDetail,
  type StorageFailure,
  type TaskPullRequest,
  type TaskPullRequestRef,
  type TaskRelease,
  type WaitingFor,
} from '@aico/shared';
import { costView, runDeferral } from '../../lib/usage-windows.ts';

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
/** ADR 0019 (REQ-31): an imported project's provenance, from the snapshots (never from the live board). */
const projectImportSelect = {
  select: {
    provider: true,
    connectionId: true,
    connectionName: true,
    boardName: true,
    createdAt: true,
    importedBy: userRef,
    items: { select: { key: true, title: true, url: true }, orderBy: { position: 'asc' } },
  },
} as const;
export const projectInclude = { createdBy: userRef, pausedBy: userRef, cancelledBy: userRef, import: projectImportSelect } as const;
/** Outputs are never loaded for the detail (REQ-21): they are served by GET /projects/:id/tasks/:taskId/output. */
export const taskOmit = { output: true, artifactInputIds: true } as const;
export const taskInclude = {
  // Phase 7: the assignee's current provider, for the derived `waitingFor` (REQ-51).
  assignee: { select: { ...agentRefSelect, currentConfigVersion: { select: { provider: true } } } },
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

/**
 * Engineering run fields (UX §9): the failure detail, the final guardrail reasons (codes, paths, and for secrets the line
 * and rule; never a value), the deadline, and from Phase 5 the run's purpose, parent and round and, for `needs_input`
 * runs, the quality-gate approval waiting on it.
 */
export function engineeringRunFields(
  row: {
    status: string;
    failureDetail: string | null;
    guardrailReasons: Prisma.JsonValue;
    runTimeoutSeconds: number | null;
    failedStep: EngineeringRunFields['failedStep'];
    failureReason: string | null;
    failurePermission: string | null;
    failureIncompatibleReason?: string | null;
    failureStatusDetail?: string | null;
    purpose: EngineeringRunFields['purpose'];
    parentRunId: string | null;
    round: number;
  },
  qualityGateApprovalId: string | null = null,
): EngineeringRunFields {
  const reasons = Array.isArray(row.guardrailReasons) ? row.guardrailReasons : [];
  return {
    failureDetail: row.failureDetail as RunFailureDetail | null,
    guardrailReasons: reasons.flatMap((reason) => {
      if (typeof reason !== 'object' || reason === null || Array.isArray(reason)) return [];
      const code = (reason as { code?: unknown }).code;
      const path = (reason as { path?: unknown }).path;
      const line = (reason as { line?: unknown }).line;
      const ruleId = (reason as { ruleId?: unknown }).ruleId;
      if (typeof code !== 'string' || !(GUARDRAIL_REASON_CODES as readonly string[]).includes(code)) return [];
      return [
        {
          code: code as GuardrailReasonCode,
          ...(typeof path === 'string' ? { path: path.slice(0, 500) } : {}),
          ...(typeof line === 'number' && Number.isInteger(line) && line > 0 ? { line } : {}),
          ...(typeof ruleId === 'string' ? { ruleId: ruleId.slice(0, 64) } : {}),
        },
      ];
    }),
    runTimeoutSeconds: row.runTimeoutSeconds,
    failedStep: row.failedStep,
    failureReason: (RUN_FAILURE_REASONS as readonly string[]).includes(row.failureReason ?? '') ? (row.failureReason as RunFailureReason) : null,
    failurePermission: (GITHUB_PERMISSIONS as readonly string[]).includes(row.failurePermission ?? '') ? (row.failurePermission as GitHubPermission) : null,
    // ADR 0020: the finer cause of a link_incompatible or github_connection_invalid run.
    incompatibleReason:
      row.failureDetail === 'link_incompatible' && (INCOMPATIBLE_REASONS as readonly string[]).includes(row.failureIncompatibleReason ?? '')
        ? (row.failureIncompatibleReason as IncompatibleReason)
        : null,
    connectionStatusDetail:
      row.failureDetail === 'github_connection_invalid' ? (githubStatusDetailSchema.safeParse(row.failureStatusDetail).data ?? null) : null,
    purpose: row.purpose,
    parentRunId: row.parentRunId,
    round: row.round,
    qualityGateApprovalId: row.purpose === 'task' && row.status === 'needs_input' ? qualityGateApprovalId : null,
  };
}

/** Engineering state of each task (Phase 4): its pull requests and the approval it waits for. */
export interface TaskEngineering {
  pullRequests: Map<string, { latest: TaskPullRequest; earlier: TaskPullRequestRef[] }>;
  approvalKinds: Map<string, ApprovalKind>;
  /** Phase 5: each task's parent role (the retry extension's rule). */
  parentRoles: Map<string, ProjectTask['assigneeRole']>;
  /** Phase 5: the latest quality-gate approval per task (for `needs_input` runs). */
  qualityGateApprovals: Map<string, string>;
  /** Phase 5: review runs nested in each coding run, and their cost. */
  reviewsByRun: Map<string, { count: number; costUsd: Prisma.Decimal }>;
  /** Phase 6: each release task's latest candidate. */
  releases: Map<string, TaskRelease>;
  /** Phase 7: what each queued task waits for (derived at read time; absent when nothing waits). */
  waiting: Map<string, WaitingFor>;
}

type ProjectRow = Prisma.ProjectGetPayload<{ include: typeof projectInclude }>;
type TaskRow = Prisma.TaskGetPayload<{ include: typeof taskInclude; omit: typeof taskOmit }>;
type RunRow = Prisma.AgentRunGetPayload<{ include: typeof runInclude }>;

export interface RunUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Sum of the reported costs (Phase 7: a call without one, Codex, adds nothing). */
  costUsd: Prisma.Decimal;
  /** Cost records (calls), and how many of them reported a cost. */
  calls: number;
  reportedCalls: number;
}

export const EMPTY_USAGE: RunUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: new Prisma.Decimal(0),
  calls: 0,
  reportedCalls: 0,
};

/** The groupBy select every usage read uses: token sums, the cost sum and the call counts. */
export const USAGE_AGGREGATE = {
  _sum: { inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, costUsd: true },
  _count: { _all: true, costUsd: true },
} as const;

export function toRunUsage(row: {
  _sum: { inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null; cacheWriteTokens: number | null; costUsd: Prisma.Decimal | null };
  _count: { _all: number; costUsd: number };
}): RunUsage {
  return {
    inputTokens: row._sum.inputTokens ?? 0,
    outputTokens: row._sum.outputTokens ?? 0,
    cacheReadTokens: row._sum.cacheReadTokens ?? 0,
    cacheWriteTokens: row._sum.cacheWriteTokens ?? 0,
    costUsd: row._sum.costUsd ?? new Prisma.Decimal(0),
    calls: row._count._all,
    reportedCalls: row._count.costUsd,
  };
}

/** Adds one usage into another (project totals). */
export function addUsage(into: RunUsage, usage: RunUsage): void {
  into.inputTokens += usage.inputTokens;
  into.outputTokens += usage.outputTokens;
  into.cacheReadTokens += usage.cacheReadTokens;
  into.cacheWriteTokens += usage.cacheWriteTokens;
  into.costUsd = into.costUsd.plus(usage.costUsd);
  into.calls += usage.calls;
  into.reportedCalls += usage.reportedCalls;
}

export const usageTokens = (usage: RunUsage) => usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;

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

export function toProjectSummary(row: Pick<ProjectRow, 'id' | 'name' | 'status' | 'createdAt' | 'updatedAt'>, usage: RunUsage): ProjectSummary {
  const cost = costView(usage.costUsd, usage.calls, usage.reportedCalls);
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    totalCostUsd: cost.costUsd,
    totalCostPartial: cost.costPartial,
    totalTokens: usageTokens(usage),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toTask(row: TaskRow, engineering: TaskEngineering): ProjectTask {
  const prs = engineering.pullRequests.get(row.id);
  return {
    id: row.id,
    kind: row.kind,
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
    parentRole: engineering.parentRoles.get(row.id) ?? null,
    latestPullRequest: prs?.latest ?? null,
    earlierPullRequests: prs?.earlier ?? [],
    approvalKind: row.status === 'awaiting_approval' ? (engineering.approvalKinds.get(row.id) ?? null) : null,
    release: engineering.releases.get(row.id) ?? null,
    waitingFor: engineering.waiting.get(row.id) ?? null,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

function toRun(row: RunRow, usage: RunUsage, engineering: TaskEngineering): ProjectRun {
  const reviews = engineering.reviewsByRun.get(row.id);
  return {
    id: row.id,
    taskId: row.taskId,
    agent: toAgentRef(row.agent),
    agentConfigVersionId: row.agentConfigVersionId,
    configVersion: row.agentConfigVersion.version,
    provider: row.provider,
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
    ...costView(usage.costUsd, usage.calls, usage.reportedCalls),
    failureCategory: row.failureCategory,
    failureMessage: row.failureMessage,
    storageFailure: storageFailureOf(row),
    retryable: row.retryable,
    costUnknown: row.costUnknown,
    deferral: runDeferral(row),
    createdAt: row.createdAt.toISOString(),
    reviewRunCount: reviews?.count ?? 0,
    reviewCostUsd: formatUsd(reviews?.costUsd),
    ...engineeringRunFields(row, engineering.qualityGateApprovals.get(row.taskId) ?? null),
  };
}

/** Root task first, then the rest in creation (id) order. */
function orderTasks(rows: TaskRow[]): TaskRow[] {
  const roots = rows.filter((t) => t.parentTaskId === null);
  const others = rows.filter((t) => t.parentTaskId !== null);
  return [...roots, ...others];
}

export function toProjectSource(row: ProjectRow['import']): ProjectSource | null {
  if (!row) return null;
  return {
    provider: row.provider,
    connectionName: row.connectionName,
    boardName: row.boardName,
    importedAt: row.createdAt.toISOString(),
    importedBy: row.importedBy,
    connectionRemoved: row.connectionId === null,
    items: row.items,
  };
}

export function toProjectDetail(
  project: ProjectRow,
  tasks: TaskRow[],
  runs: RunRow[],
  usageByRun: Map<string, RunUsage>,
  pendingApproval: PendingApproval | null,
  engineering: TaskEngineering,
  repository: ProjectDetail['repository'],
  linkable: boolean,
): ProjectDetail {
  // Totals cover every run of the project, review runs included (their cost records share the project).
  const totals = { ...EMPTY_USAGE };
  for (const usage of usageByRun.values()) addUsage(totals, usage);
  const mappedRuns = runs.map((run) => toRun(run, usageByRun.get(run.id) ?? EMPTY_USAGE, engineering));
  return {
    ...toProjectSummary(project, totals),
    brief: project.brief,
    createdBy: project.createdBy,
    completedAt: project.completedAt?.toISOString() ?? null,
    pausedAt: project.pausedAt?.toISOString() ?? null,
    pausedBy: project.pausedBy,
    pausedReason: project.pausedReason,
    cancelledAt: project.cancelledAt?.toISOString() ?? null,
    cancelledBy: project.cancelledBy,
    pendingApprovalId: pendingApproval?.id ?? null,
    pendingApproval,
    repositoryId: repository?.id ?? null,
    repository,
    linkable,
    releaseTaskId: tasks.find((task) => task.kind === 'release')?.id ?? null,
    source: toProjectSource(project.import),
    tasks: orderTasks(tasks).map((task) => toTask(task, engineering)),
    runs: mappedRuns,
    totals: {
      runCount: runs.length,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      cacheReadTokens: totals.cacheReadTokens,
      cacheWriteTokens: totals.cacheWriteTokens,
      ...costView(totals.costUsd, totals.calls, totals.reportedCalls),
    },
  };
}
