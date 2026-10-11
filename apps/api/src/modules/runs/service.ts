import type { Prisma, PrismaClient } from '@aico/database';
import {
  type ActivityRun,
  RUN_EVENT_PREVIEW_FIELDS,
  RUN_EVENTS_LIMIT,
  type RunEvent,
  type RunEventListResponse,
  type RunListQuery,
  type RunListResponse,
} from '@aico/shared';
import { notFound } from '../../lib/errors.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { agentRefSelect, EMPTY_USAGE, engineeringRunFields, formatUsd, type RunUsage, storageFailureOf, toAgentRef } from '../projects/mappers.ts';

const runSelect = {
  id: true,
  projectId: true,
  taskId: true,
  attempt: true,
  status: true,
  model: true,
  transport: true,
  startedAt: true,
  finishedAt: true,
  failureCategory: true,
  failureMessage: true,
  retryable: true,
  costUnknown: true,
  createdAt: true,
  failureDetail: true,
  guardrailReasons: true,
  runTimeoutSeconds: true,
  failedStep: true,
  failureReason: true,
  failurePermission: true,
  failureIncompatibleReason: true,
  failureStatusDetail: true,
  purpose: true,
  parentRunId: true,
  round: true,
  agent: { select: agentRefSelect },
  task: { select: { title: true, maxAttempts: true } },
  project: { select: { name: true } },
} as const;

/** Agent Activity (REQ-22): newest first; `status=running` is "running now". */
export async function listRuns(prisma: PrismaClient, ctx: OrgContext, query: RunListQuery): Promise<RunListResponse> {
  const rows = await prisma.agentRun.findMany({
    where: {
      organizationId: ctx.organizationId,
      ...(query.agentId ? { agentId: query.agentId } : {}),
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.status ? { status: { in: query.status } } : {}),
      ...(query.cursor ? { id: { lt: query.cursor } } : {}),
    },
    select: runSelect,
    orderBy: { id: 'desc' },
    take: query.limit + 1,
  });
  const page = toPage(rows, query.limit);
  // needs_input runs link to their task's quality-gate approval (Phase 5).
  const waiting = page.items.filter((r) => r.status === 'needs_input').map((r) => r.taskId);
  const gateApprovals =
    waiting.length === 0
      ? []
      : await prisma.approval.findMany({ where: { organizationId: ctx.organizationId, kind: 'quality_gate', subjectId: { in: waiting } }, select: { id: true, subjectId: true }, orderBy: { id: 'asc' } });
  const approvalByTask = new Map(gateApprovals.map((a) => [a.subjectId, a.id]));
  const usage =
    page.items.length === 0
      ? []
      : await prisma.costRecord.groupBy({
          by: ['runId'],
          where: { organizationId: ctx.organizationId, runId: { in: page.items.map((r) => r.id) } },
          _sum: { inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, costUsd: true },
        });
  const usageByRun = new Map<string, RunUsage>(
    usage.map((row) => [
      row.runId,
      {
        inputTokens: row._sum.inputTokens ?? 0,
        outputTokens: row._sum.outputTokens ?? 0,
        cacheReadTokens: row._sum.cacheReadTokens ?? 0,
        cacheWriteTokens: row._sum.cacheWriteTokens ?? 0,
        costUsd: row._sum.costUsd ?? EMPTY_USAGE.costUsd,
      },
    ]),
  );
  const items = page.items.map((row): ActivityRun => {
    const totals = usageByRun.get(row.id) ?? EMPTY_USAGE;
    return {
      id: row.id,
      projectId: row.projectId,
      projectName: row.project.name,
      taskId: row.taskId,
      taskTitle: row.task.title,
      agent: toAgentRef(row.agent),
      attempt: row.attempt,
      maxAttempts: row.task.maxAttempts,
      status: row.status,
      model: row.model,
      transport: row.transport as ActivityRun['transport'],
      startedAt: row.startedAt?.toISOString() ?? null,
      finishedAt: row.finishedAt?.toISOString() ?? null,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      cacheReadTokens: totals.cacheReadTokens,
      cacheWriteTokens: totals.cacheWriteTokens,
      costUsd: formatUsd(totals.costUsd),
      failureCategory: row.failureCategory,
      failureMessage: row.failureMessage,
      storageFailure: storageFailureOf(row),
      costUnknown: row.costUnknown,
      createdAt: row.createdAt.toISOString(),
      ...engineeringRunFields(row, approvalByTask.get(row.taskId) ?? null),
    };
  });
  return { items, nextCursor: page.nextCursor };
}

const PREVIEW_FIELDS = new Set<string>(RUN_EVENT_PREVIEW_FIELDS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Keeps only RUN_EVENT_PREVIEW_FIELDS (`issues` becomes `issueCount`). `error` keeps its user-safe `category` and `message`; its `detail` (CLI
 * stderr, operator-only) and every prompt/output preview are dropped (REQ-23).
 */
export function toPreviewPayload(payload: Prisma.JsonValue): Record<string, unknown> {
  if (!isRecord(payload)) return {};
  const preview: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (key === 'issues') {
      // Validation issues quote model output: preview only how many there were (sec L1).
      if (Array.isArray(value)) preview.issueCount = value.length;
      continue;
    }
    if (!PREVIEW_FIELDS.has(key)) continue;
    if (key === 'error') {
      if (isRecord(value)) preview.error = { category: value.category, message: value.message };
      continue;
    }
    preview[key] = value;
  }
  return preview;
}

export async function listRunEvents(prisma: PrismaClient, ctx: OrgContext, runId: string): Promise<RunEventListResponse> {
  const run = await prisma.agentRun.findFirst({ where: { id: runId, organizationId: ctx.organizationId }, select: { id: true } });
  if (!run) throw notFound('Run');
  const rows = await prisma.agentEvent.findMany({
    where: { runId, organizationId: ctx.organizationId },
    orderBy: { id: 'asc' },
    take: RUN_EVENTS_LIMIT + 1,
  });
  const items = rows.slice(0, RUN_EVENTS_LIMIT).map(
    (row): RunEvent => ({
      id: row.id,
      type: row.type as RunEvent['type'],
      payload: toPreviewPayload(row.payload),
      createdAt: row.createdAt.toISOString(),
    }),
  );
  return { runId, items, truncated: rows.length > RUN_EVENTS_LIMIT };
}
