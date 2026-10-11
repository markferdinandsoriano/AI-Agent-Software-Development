import { describe, expect, it } from 'vitest';
import {
  approvalListQuerySchema,
  approvalListResponseSchema,
  approvalSchema,
  approvalTaskIds,
  AUDIT_ACTIONS,
  AUDIT_TARGET_TYPES,
  boardTaskSchema,
  ERROR_CODES,
  DEFAULT_QUALITY_POLICY,
  DEFAULT_RELEASE_POLICY,
  isRetryableTask,
  LIVE_EVENT_TYPES,
  liveEventSchema,
  OPEN_PROJECT_STATUSES,
  PROJECT_PAUSED_REASONS,
  UNAVAILABLE_AGENT_STATES,
  RUN_EVENT_PREVIEW_FIELDS,
  organizationSettingsSchema,
  rejectApprovalBodySchema,
  runEventListResponseSchema,
  runListQuerySchema,
  runListResponseSchema,
  taskListQuerySchema,
  taskListResponseSchema,
  taskOutputResponseSchema,
  updateOrganizationSettingsBodySchema,
  usageQuerySchema,
  usageResponseSchema,
} from '../index.ts';

const id = '01920000-0000-7000-8000-000000000001';
const now = '2026-10-10T00:00:00.000Z';
const agent = { id, name: 'BA', role: 'BUSINESS_ANALYST', archived: false, enabled: true, suspended: false };

describe('Phase 2B vocabulary', () => {
  it('adds the control, approval and budget error codes', () => {
    for (const code of [
      'TASK_NOT_RETRYABLE',
      'AGENT_UNAVAILABLE',
      'AGENT_BUDGET_EXCEEDED',
      'ORG_BUDGET_EXCEEDED',
      'PROJECT_CANCELLED',
      'APPROVAL_ALREADY_DECIDED',
      'SERVICE_UNAVAILABLE',
    ]) {
      expect(ERROR_CODES).toContain(code);
    }
  });

  it('adds the control audit actions and targets', () => {
    expect(AUDIT_ACTIONS).toMatchObject({
      PROJECT_PAUSED: 'project.paused',
      PROJECT_RESUMED: 'project.resumed',
      PROJECT_CANCELLED: 'project.cancelled',
      TASK_RETRIED: 'task.retried',
      APPROVAL_APPROVED: 'approval.approved',
      APPROVAL_REJECTED: 'approval.rejected',
      ORGANIZATION_SETTINGS_UPDATED: 'organization.settings_updated',
    });
    expect(AUDIT_TARGET_TYPES).toEqual(expect.arrayContaining(['task', 'approval']));
  });

  it('names why a retry’s agent cannot run (details.agentState of AGENT_UNAVAILABLE)', () => {
    expect(UNAVAILABLE_AGENT_STATES).toEqual(['unassigned', 'archived', 'disabled', 'suspended']);
  });

  it('names why a project is paused', () => {
    expect(PROJECT_PAUSED_REASONS).toEqual(['owner', 'org_budget_exceeded']);
  });

  it('counts paused and cancelling projects as open', () => {
    expect(OPEN_PROJECT_STATUSES).toEqual(['active', 'paused', 'cancelling']);
  });

  it('decides retry eligibility from status and blocked reason', () => {
    expect(isRetryableTask({ status: 'failed', blockedReason: null })).toBe(true);
    expect(isRetryableTask({ status: 'blocked', blockedReason: 'budget_exceeded' })).toBe(true);
    expect(isRetryableTask({ status: 'blocked', blockedReason: 'org_budget_exceeded' })).toBe(true);
    expect(isRetryableTask({ status: 'blocked', blockedReason: 'agent_unavailable' })).toBe(true);
    expect(isRetryableTask({ status: 'blocked', blockedReason: 'no_eligible_agent' })).toBe(true);
    expect(isRetryableTask({ status: 'blocked', blockedReason: 'dependency_not_satisfiable' })).toBe(false);
    expect(isRetryableTask({ status: 'cancelled', blockedReason: 'plan_rejected' })).toBe(false);
    expect(isRetryableTask({ status: 'succeeded', blockedReason: null })).toBe(false);
  });
});

describe('Task Board and task output', () => {
  it('accepts one or many statuses in the query', () => {
    expect(taskListQuerySchema.parse({ status: 'queued' }).status).toEqual(['queued']);
    expect(taskListQuerySchema.parse({ status: ['failed', 'cancelled'], limit: '50' })).toMatchObject({
      status: ['failed', 'cancelled'],
      limit: 50,
    });
    expect(taskListQuerySchema.safeParse({ status: 'done' }).success).toBe(false);
    expect(taskListQuerySchema.safeParse({ projectId: 'x' }).success).toBe(false);
  });

  it('parses a board page with counts and never an output', () => {
    const task = {
      id,
      projectId: id,
      projectName: 'P',
      projectSource: null,
      parentTaskId: null,
      title: 'T',
      assigneeRole: 'BUSINESS_ANALYST',
      assignee: agent,
      status: 'awaiting_approval',
      blockedReason: null,
      attempts: 0,
      maxAttempts: 3,
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
      latestPullRequest: null,
      approvalKind: 'project_plan',
      kind: 'work',
      release: null,
    };
    const page = taskListResponseSchema.parse({
      items: [task],
      nextCursor: null,
      counts: { pending: 0, awaiting_approval: 1, queued: 0, running: 0, succeeded: 0, failed: 0, blocked: 0, cancelled: 0 },
    });
    expect(page.counts.awaiting_approval).toBe(1);
    expect(boardTaskSchema.parse(task)).not.toHaveProperty('output');
    // ADR 0019 (REQ-33): imported projects' cards carry the provider; the field is required (null when hand-written).
    expect(boardTaskSchema.parse({ ...task, projectSource: 'clickup' }).projectSource).toBe('clickup');
    const { projectSource: _omitted, ...withoutSource } = task;
    expect(boardTaskSchema.safeParse(withoutSource).success).toBe(false);
  });

  it('parses a task output', () => {
    expect(taskOutputResponseSchema.parse({ taskId: id, outputSchemaId: 'ceo.delegation', output: { summary: 's' } }).taskId).toBe(id);
  });
});

describe('Agent Activity', () => {
  it('parses the runs query, page and event timeline', () => {
    expect(runListQuerySchema.parse({ status: 'running' }).status).toEqual(['running']);
    const run = {
      id,
      projectId: id,
      projectName: 'P',
      taskId: id,
      taskTitle: 'T',
      agent,
      attempt: 1,
      maxAttempts: 3,
      status: 'cancelled',
      model: 'claude-haiku-5-5',
      transport: 'fake',
      startedAt: now,
      finishedAt: now,
      inputTokens: 1,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: '0.004200',
      failureCategory: 'cancelled_by_owner',
      failureMessage: 'Cancelled by the owner.',
      storageFailure: null,
      costUnknown: true,
      failureDetail: null,
      guardrailReasons: [],
      runTimeoutSeconds: null,
      failedStep: null,
      purpose: 'task',
      parentRunId: null,
      round: 0,
      qualityGateApprovalId: null,
      createdAt: now,
    };
    expect(runListResponseSchema.parse({ items: [run], nextCursor: null }).items[0]?.failureCategory).toBe('cancelled_by_owner');
    const events = runEventListResponseSchema.parse({
      runId: id,
      items: [{ id, type: 'model.result', payload: { error: { category: 'aborted' }, costUnknown: true }, createdAt: now }],
      truncated: false,
    });
    expect(events.items).toHaveLength(1);
  });
});

describe('run event previews', () => {
  it('lists the payload fields safe to preview and excludes prompts, outputs and diagnostics', () => {
    expect(RUN_EVENT_PREVIEW_FIELDS).toEqual(expect.arrayContaining(['callIndex', 'usage', 'costUsd', 'costUnknown', 'error', 'status']));
    for (const unsafe of ['prompt', 'output', 'detail', 'stderr', 'issues']) expect(RUN_EVENT_PREVIEW_FIELDS).not.toContain(unsafe);
    // Validation issues quote model output: only their number is previewed (sec L1).
    expect(RUN_EVENT_PREVIEW_FIELDS).toContain('issueCount');
  });
});

describe('approvals', () => {
  const approval = {
    id,
    kind: 'project_plan',
    subjectType: 'project',
    subjectId: id,
    projectId: id,
    task: null,
    deployment: null,
    project: { id, name: 'P', status: 'active' },
    status: 'pending',
    payload: {
      summary: 'Plan',
      tasks: [
        {
          taskId: id,
          key: 'requirements',
          title: 'Specify',
          role: 'BUSINESS_ANALYST',
          objective: 'o',
          acceptanceCriteria: ['c'],
          dependsOn: [],
          runnable: true,
        },
      ],
    },
    createdAt: now,
    decidedBy: null,
    decidedAt: null,
    reason: null,
  };

  it('parses an approval and a list with the pending count', () => {
    expect(approvalTaskIds(approvalSchema.parse(approval).payload)).toHaveLength(1);
    expect(approvalListResponseSchema.parse({ items: [approval], nextCursor: null, pendingCount: 1 }).pendingCount).toBe(1);
    expect(approvalListQuerySchema.parse({ status: 'pending' }).status).toBe('pending');
  });

  it('requires a trimmed, NFC, NUL-free reason of 1-1000 characters to reject', () => {
    expect(rejectApprovalBodySchema.parse({ reason: '  Too broad  ' }).reason).toBe('Too broad');
    expect(rejectApprovalBodySchema.parse({ reason: 'é' }).reason).toBe('é');
    expect(rejectApprovalBodySchema.safeParse({ reason: '   ' }).success).toBe(false);
    expect(rejectApprovalBodySchema.safeParse({ reason: 'x'.repeat(1001) }).success).toBe(false);
    expect(rejectApprovalBodySchema.safeParse({ reason: 'a\u0000b' }).success).toBe(false);
    expect(rejectApprovalBodySchema.safeParse({}).success).toBe(false);
  });
});

describe('usage and organization settings', () => {
  it('accepts today and 30d only', () => {
    expect(usageQuerySchema.parse({}).range).toBe('today');
    expect(usageQuerySchema.parse({ range: '30d' }).range).toBe('30d');
    expect(usageQuerySchema.safeParse({ range: '7d' }).success).toBe(false);
  });

  it('parses a usage response', () => {
    const totals = { costUsd: '0.013200', inputTokens: 3000, outputTokens: 1250, cacheReadTokens: 0, cacheWriteTokens: 0, runCount: 2 };
    const usage = usageResponseSchema.parse({
      range: '30d',
      from: now,
      to: now,
      totals,
      byProject: [{ projectId: id, name: 'P', ...totals }],
      byAgent: [{ agentId: id, name: 'CEO', role: 'CEO', archived: false, ...totals }],
      byDepartment: [{ departmentId: id, name: 'Executive Office', ...totals }],
      byModel: [{ model: 'claude-haiku-5-5', ...totals }],
      limits: {
        organizationDailyLimitUsd: '10.00',
        organizationSpentTodayUsd: '0.013200',
        organizationState: 'ok',
        requirePlanApproval: true,
        agents: [
          { agentId: id, name: 'CEO', role: 'CEO', limitUsd: '5.00', limitSource: 'worker_default', spentTodayUsd: '4.100000', state: 'near' },
        ],
      },
    });
    expect(usage.limits.agents[0]?.state).toBe('near');
    expect(usage.byAgent[0]?.archived).toBe(false);
  });

  it('validates the settings patch', () => {
    expect(updateOrganizationSettingsBodySchema.parse({ dailyCostLimitUsd: '12.50' })).toEqual({ dailyCostLimitUsd: '12.50' });
    expect(updateOrganizationSettingsBodySchema.parse({ dailyCostLimitUsd: null })).toEqual({ dailyCostLimitUsd: null });
    expect(updateOrganizationSettingsBodySchema.parse({ requirePlanApproval: false })).toEqual({ requirePlanApproval: false });
    for (const bad of [{}, { dailyCostLimitUsd: '1.234' }, { dailyCostLimitUsd: '-1' }, { dailyCostLimitUsd: 5 }, { dailyCostLimitUsd: '123456789' }]) {
      expect(updateOrganizationSettingsBodySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(organizationSettingsSchema.parse({ dailyCostLimitUsd: null, requirePlanApproval: true, qualityPolicy: DEFAULT_QUALITY_POLICY, releasePolicy: DEFAULT_RELEASE_POLICY, maxConcurrentRunsPerProject: 2, maxConcurrentRuns: null }).requirePlanApproval).toBe(true);
  });
});

describe('live events', () => {
  it('parses a notification payload holding ids and status only', () => {
    expect(LIVE_EVENT_TYPES).toEqual([
      'project.status',
      'task.status',
      'run.status',
      'run.cost',
      'approval.status',
      'agent.status',
      'budget.org_limit',
      'artifact.created',
      'repository.status',
      'pull_request.status',
      'check_run.created',
      'defect.status',
      'review.created',
      'release.status',
      'environment.status',
      'deployment.status',
      'release_review.created',
      'mcp_connection.status',
      'external_board.status',
    ]);
    const event = liveEventSchema.parse({ v: 1, organizationId: id, type: 'task.status', projectId: id, taskId: id, status: 'running', at: now });
    expect(event.type).toBe('task.status');
    expect(liveEventSchema.safeParse({ v: 1, organizationId: id, type: 'task.output', at: now }).success).toBe(false);
  });
});
