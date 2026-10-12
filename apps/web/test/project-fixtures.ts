import type { ProjectAgentRef, ProjectDetail, ProjectRun, ProjectTask } from '@aico/shared';

export const at = '2026-10-10T09:00:00.000Z';
let counter = 0;
export const uuid = () => `0190a000-0000-7000-8000-${(++counter).toString(16).padStart(12, '0')}`;

export const ceo: ProjectAgentRef = { id: uuid(), name: 'Chief Executive', role: 'CEO', archived: false, enabled: true, suspended: false };
export const ba: ProjectAgentRef = { id: uuid(), name: 'Bea Analyst', role: 'BUSINESS_ANALYST', archived: false, enabled: true, suspended: false };

export function task(overrides: Partial<ProjectTask> = {}): ProjectTask {
  return {
    id: uuid(),
    kind: 'work',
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
    artifacts: [],
    traceIds: [],
    estimate: null,
    parentRole: null,
    latestPullRequest: null,
    earlierPullRequests: [],
    approvalKind: null,
    release: null,
    waitingFor: null,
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
    provider: 'anthropic',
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
    costPartial: false,
    failureCategory: null,
    failureMessage: null,
    storageFailure: null,
    retryable: null,
    deferral: null,
    costUnknown: false,
    failureDetail: null,
    guardrailReasons: [],
    runTimeoutSeconds: null,
    failedStep: null,
    failureReason: null,
    failurePermission: null,
    purpose: 'task',
    parentRunId: null,
    round: 0,
    qualityGateApprovalId: null,
    reviewRunCount: 0,
    reviewCostUsd: '0.000000',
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
    totalCostPartial: false,
    totalTokens: 0,
    createdAt: at,
    updatedAt: at,
    brief: 'Build a launch plan.',
    createdBy: { id: uuid(), name: 'Olive Owner' },
    source: null,
    completedAt: null,
    pausedAt: null,
    pausedBy: null,
    pausedReason: null,
    cancelledAt: null,
    cancelledBy: null,
    pendingApprovalId: null,
    pendingApproval: null,
    repositoryId: null,
    repository: null,
    linkable: false,
    releaseTaskId: null,
    tasks: [],
    runs: [],
    totals: { runCount: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: '0.000000', costPartial: false },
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
    totals: { runCount: 2, inputTokens: 3000, outputTokens: 1250, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: '0.013200', costPartial: false },
  });
}

export const pm: ProjectAgentRef = { id: uuid(), name: 'Pat Manager', role: 'PRODUCT_MANAGER', archived: false, enabled: true, suspended: false };
export const el: ProjectAgentRef = { id: uuid(), name: 'Eli Lead', role: 'ENGINEERING_LEAD', archived: false, enabled: true, suspended: false };

/** A Phase 3 Business Analyst output (v2: stable ids). */
export const baOutputV2 = {
  summary: 'A minimal first release.',
  userStories: [{ id: 'US-1', asA: 'project owner', iWant: 'to submit a brief', soThat: 'work starts', acceptanceCriteria: ['A brief can be submitted.'] }],
  functionalRequirements: [{ id: 'FR-1', statement: 'Store each brief.', priority: 'must' }],
  nonFunctionalRequirements: [{ id: 'NFR-1', statement: 'Pages meet WCAG 2.2 AA.' }],
  assumptions: [],
  openQuestions: [],
};

export const pmOutput = {
  summary: 'One epic delivers the workflow.',
  epics: [
    {
      id: 'EP-1',
      title: 'Brief to status',
      goal: 'Follow progress.',
      requirementIds: ['US-1'],
      stories: [
        { id: 'ST-1', title: 'Submit', asA: 'owner', iWant: 'to submit', soThat: 'work starts', acceptanceCriteria: ['Saved.'], priority: 'must', estimate: 's', requirementIds: ['FR-1'] },
      ],
    },
  ],
  releasePlan: [{ name: 'First release', storyIds: ['ST-1'] }],
  risks: [],
  assumptions: [],
  openQuestions: [],
};

export const elOutput = {
  summary: 'A web app over an API.',
  architecture: {
    overview: 'Web and API.',
    components: [
      { name: 'Web', responsibility: 'Pages', technology: 'Next.js' },
      { name: 'API', responsibility: 'Data', technology: 'Fastify' },
    ],
    dataModel: [],
    integrations: [],
  },
  decisions: [{ title: 'Database', choice: 'PostgreSQL', rationale: 'Transactions.', alternatives: [] }],
  nonFunctional: [],
  engineeringTasks: [
    { key: 'api', role: 'BACKEND', title: 'Build the API', objective: 'Serve data.', acceptanceCriteria: ['Persists.'], traceIds: ['FR-1'], estimate: 'm', dependsOn: [] },
    { key: 'qa', role: 'QA', title: 'Test the release', objective: 'Cover it.', acceptanceCriteria: ['Green.'], traceIds: ['ST-1', 'NFR-1'], estimate: 's', dependsOn: ['api'] },
  ],
  risks: [],
  openQuestions: [],
};

/** The Phase 3 chain: CEO → BA → PM → Eng Lead (two engineering tasks), plus one FRONTEND delegation blocked until Phase 4. */
export function planningProject(): ProjectDetail {
  const root = task({ status: 'succeeded', attempts: 1, hasOutput: true });
  const child = (overrides: Partial<ProjectTask>) => task({ parentTaskId: root.id, createdByAgentId: ceo.id, status: 'succeeded', attempts: 1, hasOutput: true, ...overrides });
  const requirements = child({
    title: 'Specify requirements',
    assigneeRole: 'BUSINESS_ANALYST',
    assignee: ba,
    delegationKey: 'requirements',
    outputSchemaId: 'business_analyst.requirements',
  });
  requirements.artifacts = [{ id: uuid(), kind: 'requirements', version: 1, title: 'Specify requirements' }];
  const backlog = child({ title: 'Plan the backlog', assigneeRole: 'PRODUCT_MANAGER', assignee: pm, delegationKey: 'backlog', outputSchemaId: 'product_manager.backlog', dependsOnTaskIds: [requirements.id] });
  backlog.artifacts = [{ id: uuid(), kind: 'backlog', version: 1, title: 'Plan the backlog' }];
  const plan = child({
    title: 'Write the technical plan',
    assigneeRole: 'ENGINEERING_LEAD',
    assignee: el,
    delegationKey: 'technical-plan',
    outputSchemaId: 'engineering_lead.technical_plan',
    dependsOnTaskIds: [requirements.id, backlog.id],
  });
  plan.artifacts = [{ id: uuid(), kind: 'technical_plan', version: 1, title: 'Write the technical plan' }];
  const webApp = child({
    title: 'Build the web app',
    assigneeRole: 'FRONTEND',
    assignee: null,
    delegationKey: 'web-app',
    outputSchemaId: null,
    status: 'blocked',
    blockedReason: 'role_not_runnable_until_phase_4',
    attempts: 0,
    hasOutput: false,
    dependsOnTaskIds: [plan.id],
  });
  const engineering = (overrides: Partial<ProjectTask>) =>
    task({
      parentTaskId: plan.id,
      parentRole: 'ENGINEERING_LEAD',
      createdByAgentId: el.id,
      assignee: null,
      outputSchemaId: null,
      status: 'blocked',
      acceptanceCriteria: ['Done.'],
      ...overrides,
    });
  const api = engineering({ title: 'Build the API', objective: 'Serve data.', assigneeRole: 'BACKEND', delegationKey: 'api', blockedReason: 'role_not_runnable_until_phase_4', traceIds: ['FR-1'], estimate: 'm' });
  const qa = engineering({
    title: 'Test the release',
    objective: 'Cover it.',
    assigneeRole: 'QA',
    delegationKey: 'qa',
    blockedReason: 'role_not_runnable_until_phase_5',
    traceIds: ['ST-1', 'NFR-1', 'XX-9'],
    estimate: 's',
    dependsOnTaskIds: [api.id],
  });
  return project({
    status: 'completed',
    completedAt: at,
    tasks: [root, requirements, backlog, plan, webApp, api, qa],
    runs: [run(root.id, { transport: 'fake' }), run(requirements.id, { agent: ba, transport: 'fake' })],
  });
}

export const fe: ProjectAgentRef = { id: uuid(), name: 'Fern Frontend', role: 'FRONTEND', archived: false, enabled: true, suspended: false };
export const be: ProjectAgentRef = { id: uuid(), name: 'Bo Backend', role: 'BACKEND', archived: false, enabled: true, suspended: false };
export const ux: ProjectAgentRef = { id: uuid(), name: 'Uma Designer', role: 'UI_UX', archived: false, enabled: true, suspended: false };

const passedSummary = {
  state: 'passed' as const,
  steps: [
    { step: 'install' as const, status: 'passed' as const },
    { step: 'build' as const, status: 'passed' as const },
    { step: 'test' as const, status: 'passed' as const },
  ],
};

/**
 * A Phase 4 project after the technical plan was approved: the design spec is done, the API merged (after a closed
 * first attempt), the web task is running with an open pull request, and security and QA wait for Phase 5.
 */
export function engineeringProject(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  const root = task({ status: 'succeeded', attempts: 1, hasOutput: true });
  const plan = task({ parentTaskId: root.id, title: 'Write the technical plan', assigneeRole: 'ENGINEERING_LEAD', assignee: el, status: 'succeeded', attempts: 1 });
  plan.artifacts = [{ id: uuid(), kind: 'technical_plan', version: 1, title: 'Write the technical plan' }];
  const engineering = (overrides: Partial<ProjectTask>) =>
    task({ parentTaskId: plan.id, parentRole: 'ENGINEERING_LEAD', createdByAgentId: el.id, acceptanceCriteria: ['Done.'], estimate: 'm', ...overrides });
  const design = engineering({ title: 'Design the pages', assigneeRole: 'UI_UX', assignee: ux, status: 'succeeded', attempts: 1, hasOutput: true, outputSchemaId: 'ui_ux.design_spec' });
  design.artifacts = [{ id: uuid(), kind: 'design_spec', version: 1, title: 'Design the pages' }];
  const repositoryId = uuid();
  const api = engineering({
    title: 'Build the briefs API',
    assigneeRole: 'BACKEND',
    assignee: be,
    status: 'succeeded',
    attempts: 2,
    hasOutput: true,
    outputSchemaId: 'engineer.code_change',
    latestPullRequest: {
      id: uuid(),
      repositoryId,
      number: 2,
      branch: 'task/api-2',
      status: 'merged',
      closedReason: null,
      mergeState: 'merged',
      checkSummary: passedSummary,
      externalUrl: null,
      mergedAt: at,
      gateState: 'not_applicable',
      openDefectCount: 0,
      baseBranch: 'main',
    },
    earlierPullRequests: [{ id: uuid(), number: 1, status: 'closed', mergeState: 'closed_conflict' }],
  });
  api.artifacts = [{ id: uuid(), kind: 'code_change', version: 1, title: 'Build the briefs API' }];
  const web = engineering({
    title: 'Build the web pages',
    assigneeRole: 'FRONTEND',
    assignee: fe,
    status: 'running',
    attempts: 1,
    dependsOnTaskIds: [design.id, api.id],
    latestPullRequest: {
      id: uuid(),
      repositoryId,
      number: 3,
      branch: 'task/web-1',
      status: 'open',
      closedReason: null,
      mergeState: 'checks_running',
      checkSummary: { state: 'pending', steps: [{ step: 'install', status: 'passed' }, { step: 'build', status: null }, { step: 'test', status: null }] },
      externalUrl: null,
      mergedAt: null,
      gateState: 'not_applicable',
      openDefectCount: 0,
      baseBranch: 'main',
    },
  });
  const security = engineering({ title: 'Review the API', assigneeRole: 'SECURITY', assignee: null, status: 'blocked', blockedReason: 'role_not_runnable_until_phase_5', outputSchemaId: null, dependsOnTaskIds: [api.id] });
  const qa = engineering({ title: 'Test the release', assigneeRole: 'QA', assignee: null, status: 'blocked', blockedReason: 'role_not_runnable_until_phase_5', outputSchemaId: null });
  const docs = engineering({
    title: 'Write the docs',
    assigneeRole: 'FRONTEND',
    assignee: fe,
    status: 'blocked',
    blockedReason: 'dependency_not_runnable_until_phase_5',
    dependsOnTaskIds: [qa.id],
  });
  return project({
    tasks: [root, plan, design, api, web, security, qa, docs],
    runs: [run(api.id, { agent: be, attempt: 1, status: 'failed', failureCategory: 'tool_error', failureDetail: 'merge_conflict', failureMessage: 'The change conflicted.' }), run(api.id, { agent: be, attempt: 2 })],
    repositoryId,
    repository: { id: repositoryId, name: 'launch-plan', provider: 'local', status: 'ready', origin: 'created', targetBranch: 'main', githubOwner: null },
    ...overrides,
  });
}
