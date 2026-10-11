import type { ProjectAgentRef, ProjectDetail, ProjectRun, ProjectTask } from '@aico/shared';

export const at = '2026-10-10T09:00:00.000Z';
let counter = 0;
export const uuid = () => `0190a000-0000-7000-8000-${(++counter).toString(16).padStart(12, '0')}`;

export const ceo: ProjectAgentRef = { id: uuid(), name: 'Chief Executive', role: 'CEO', archived: false, enabled: true, suspended: false };
export const ba: ProjectAgentRef = { id: uuid(), name: 'Bea Analyst', role: 'BUSINESS_ANALYST', archived: false, enabled: true, suspended: false };

export function task(overrides: Partial<ProjectTask> = {}): ProjectTask {
  return {
    id: uuid(),
    parentTaskId: null,
    title: 'Launch plan',
    objective: 'Build a launch plan.',
    acceptanceCriteria: [],
    assigneeRole: 'CEO',
    assignee: ceo,
    createdByAgentId: null,
    delegationKey: null,
    dependsOnTaskIds: [],
    status: 'queued',
    blockedReason: null,
    outputSchemaId: 'ceo.delegation',
    hasOutput: false,
    attempts: 0,
    maxAttempts: 3,
    createdAt: at,
    updatedAt: at,
    finishedAt: null,
    ...overrides,
  };
}

export function run(taskId: string, overrides: Partial<ProjectRun> = {}): ProjectRun {
  return {
    id: uuid(),
    taskId,
    agent: ceo,
    agentConfigVersionId: uuid(),
    configVersion: 1,
    model: 'claude-haiku-5-5',
    transport: 'claude-cli',
    attempt: 1,
    status: 'succeeded',
    startedAt: at,
    finishedAt: '2026-10-10T09:00:42.000Z',
    inputTokens: 1204,
    outputTokens: 356,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: '0.000312',
    failureCategory: null,
    failureMessage: null,
    retryable: null,
    costUnknown: false,
    createdAt: at,
    ...overrides,
  };
}

export function project(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  return {
    id: uuid(),
    name: 'Launch plan',
    status: 'active',
    totalCostUsd: '0.000000',
    createdAt: at,
    updatedAt: at,
    brief: 'Build a launch plan.',
    createdBy: { id: uuid(), name: 'Olive Owner' },
    completedAt: null,
    pausedAt: null,
    pausedBy: null,
    pausedReason: null,
    cancelledAt: null,
    cancelledBy: null,
    pendingApprovalId: null,
    tasks: [],
    runs: [],
    totals: { runCount: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: '0.000000' },
    ...overrides,
  };
}

/** The CEO output of `completedProject()` (loaded on demand). */
export const ceoOutput = {
  summary: 'Start with requirements discovery.',
  delegations: [
    { key: 'requirements', role: 'BUSINESS_ANALYST', title: 'Specify requirements', objective: 'Write them.', acceptanceCriteria: ['Done.'], dependsOn: [] },
    { key: 'backlog', role: 'PRODUCT_MANAGER', title: 'Plan the backlog', objective: 'Plan it.', acceptanceCriteria: ['Ordered.'], dependsOn: ['requirements'] },
  ],
};

/** The Business Analyst output of `completedProject()`. */
export const baOutput = {
  summary: 'A minimal first release.',
  userStories: [{ asA: 'project owner', iWant: 'to submit a brief', soThat: 'work starts', acceptanceCriteria: ['A brief can be submitted.'] }],
  functionalRequirements: [{ id: 'FR-1', statement: 'Store each brief.', priority: 'must' }],
  nonFunctionalRequirements: ['Pages meet WCAG 2.2 AA.'],
  assumptions: [],
  openQuestions: ['Which integrations first?'],
};

/** The fake transport's story: the CEO delegates to the BA (requirements) and the PM (backlog, blocked until Phase 3). */
export function completedProject(): ProjectDetail {
  const root = task({ status: 'succeeded', attempts: 1, hasOutput: true });
  const requirements = task({
    parentTaskId: root.id,
    title: 'Specify requirements',
    objective: 'Write them.',
    acceptanceCriteria: ['Done.'],
    assigneeRole: 'BUSINESS_ANALYST',
    assignee: ba,
    createdByAgentId: ceo.id,
    delegationKey: 'requirements',
    status: 'succeeded',
    outputSchemaId: 'business_analyst.requirements',
    attempts: 1,
    hasOutput: true,
  });
  const backlog = task({
    parentTaskId: root.id,
    title: 'Plan the backlog',
    objective: 'Plan it.',
    acceptanceCriteria: ['Ordered.'],
    assigneeRole: 'PRODUCT_MANAGER',
    assignee: null,
    createdByAgentId: ceo.id,
    delegationKey: 'backlog',
    dependsOnTaskIds: [requirements.id],
    status: 'blocked',
    blockedReason: 'role_not_runnable_until_phase_3',
    outputSchemaId: null,
  });
  const runs = [
    run(root.id, { transport: 'fake', costUsd: '0.004200', inputTokens: 1200, outputTokens: 350 }),
    run(requirements.id, { agent: ba, transport: 'fake', costUsd: '0.009000', inputTokens: 1800, outputTokens: 900 }),
  ];
  return project({
    status: 'completed',
    totalCostUsd: '0.013200',
    completedAt: at,
    tasks: [root, requirements, backlog],
    runs,
    totals: { runCount: 2, inputTokens: 3000, outputTokens: 1250, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: '0.013200' },
  });
}
