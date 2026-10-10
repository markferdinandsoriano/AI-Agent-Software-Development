import type { CheckRun, PullRequestDetail, PullRequestSummary, RepositoryDetail, RepositorySummary } from '@aico/shared';
import { at, uuid } from './project-fixtures';

export const sha = (c: string) => c.repeat(40);

export const zeroSeverities = () => ({ critical: 0, high: 0, medium: 0, low: 0 });
export const noDefectCounts = () => ({ open: 0, blockingOpen: 0, openBySeverity: zeroSeverities(), blockingOpenBySeverity: zeroSeverities() });

export function repository(overrides: Partial<RepositorySummary> = {}): RepositorySummary {
  return {
    id: uuid(),
    project: { id: uuid(), name: 'Spring launch', status: 'active' },
    provider: 'local',
    name: 'spring-launch',
    defaultBranch: 'main',
    status: 'ready',
    externalUrl: null,
    templateVersion: 1,
    pullRequestCounts: { open: 1, merged: 2, closed: 0 },
    mainSha: sha('d'),
    failureDetail: null,
    provisioningTaskId: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

export function checkRun(overrides: Partial<CheckRun> = {}): CheckRun {
  return {
    id: uuid(),
    step: 'install',
    status: 'passed',
    headSha: sha('a'),
    durationMs: 4200,
    exitCode: 0,
    summary: 'npm ci passed.',
    trigger: 'initial',
    timeoutSeconds: 300,
    stepLimitSeconds: 300,
    logSizeBytes: 12 * 1024,
    logTruncated: false,
    createdAt: at,
    ...overrides,
  };
}

export const passedChecks = (headSha = sha('a'), trigger: CheckRun['trigger'] = 'initial') =>
  (['install', 'build', 'test'] as const).map((step, i) => checkRun({ step, headSha, trigger, createdAt: `2026-10-10T09:0${i}:00.000Z` }));

export function pullRequestSummary(overrides: Partial<PullRequestSummary> = {}): PullRequestSummary {
  const repositoryId = uuid();
  return {
    id: uuid(),
    repositoryId,
    number: 1,
    title: 'Build the briefs API',
    branch: 'task/api-1',
    status: 'open',
    closedReason: null,
    mergeState: 'checks_running',
    task: { id: uuid(), title: 'Build the briefs API', assigneeRole: 'BACKEND', status: 'running', delegationKey: 'api' },
    attempt: 1,
    headSha: sha('a'),
    mergedSha: null,
    externalUrl: null,
    checks: { state: 'pending', steps: [{ step: 'install', status: 'passed' }, { step: 'build', status: null }, { step: 'test', status: null }] },
    changedFiles: 2,
    createdAt: at,
    updatedAt: at,
    mergedAt: null,
    closedAt: null,
    ...overrides,
  };
}

export function repositoryDetail(overrides: Partial<RepositoryDetail> = {}): RepositoryDetail {
  return { ...repository(), branches: [], pullRequests: [], nextCursor: null, ...overrides };
}

export function pullRequestDetail(overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  const base = pullRequestSummary();
  return {
    ...base,
    repository: { id: base.repositoryId, name: 'spring-launch', provider: 'local', defaultBranch: 'main', externalUrl: null },
    project: { id: uuid(), name: 'Spring launch', status: 'active' },
    runId: uuid(),
    maxAttempts: 3,
    traceIds: ['FR-1', 'ST-1'],
    agent: { id: uuid(), name: 'Bo Backend', role: 'BACKEND' },
    dependencies: [],
    otherAttempts: [],
    codeChangeArtifactId: null,
    codeChangeArtifactVersion: null,
    stepTimeoutSeconds: 300,
    baseSha: sha('d'),
    body: 'Task: Build the briefs API',
    codeChange: {
      summary: 'Added the briefs endpoint <script>alert(1)</script>.',
      approach: 'A small Fastify route.',
      testsAdded: ['api/src/briefs.test.ts', 'api/src/ghost.test.ts'],
      followUps: [],
    },
    diffStats: [
      { path: 'api/src/briefs.ts', change: 'added', additions: 20, deletions: 0, bytes: 400, binary: false },
      { path: 'api/src/briefs.test.ts', change: 'added', additions: 12, deletions: 0, bytes: 300, binary: false },
    ],
    checkRuns: [],
    prePhase5: true,
    gates: [],
    mergeReady: false,
    reviews: [],
    defectCounts: noDefectCounts(),
    gatePolicy: null,
    remediationRounds: 0,
    reviewedHeadSha: null,
    cost: { codingUsd: '0.004200', reviewUsd: '0.000000' },
    pendingApprovalId: null,
    acceptedGate: null,
    acceptanceCriteria: ['Persists briefs.'],
    testPlanArtifactId: null,
    ...overrides,
  };
}
