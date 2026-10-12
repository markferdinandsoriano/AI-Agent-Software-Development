import { DEFAULT_QUALITY_POLICY, QUALITY_GATES } from '@aico/shared';
import type { CheckRun, Gate, PullRequestDetail, PullRequestReview, PullRequestSummary, QualityPolicyDto, RepositoryDetail, RepositorySummary } from '@aico/shared';
import { at, uuid } from './project-fixtures';

export const sha = (c: string) => c.repeat(40);

export const zeroSeverities = () => ({ critical: 0, high: 0, medium: 0, low: 0 });
export const noDefectCounts = () => ({ open: 0, blockingOpen: 0, openBySeverity: zeroSeverities(), blockingOpenBySeverity: zeroSeverities() });

export function repository(overrides: Partial<RepositorySummary> = {}): RepositorySummary {
  return {
    id: uuid(),
    project: { id: uuid(), name: 'Spring launch', status: 'active' },
    provider: 'local',
    origin: 'created',
    name: 'spring-launch',
    defaultBranch: 'main',
    targetBranch: 'main',
    pendingTargetBranch: null,
    githubOwner: null,
    retargetFailureDetail: null,
    retargetFailedBranch: null,
    retargetFailedAt: null,
    incompatibleReason: null,
    createdTargetBranch: false,
    checkCapabilities: null,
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
    baseBranch: 'main',
    createdAt: at,
    updatedAt: at,
    mergedAt: null,
    closedAt: null,
    ...overrides,
  };
}

export function repositoryDetail(overrides: Partial<RepositoryDetail> = {}): RepositoryDetail {
  return { ...repository(), targetChangeBlockedReason: null, branches: [], pullRequests: [], nextCursor: null, ...overrides };
}

export function pullRequestDetail(overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  const base = pullRequestSummary();
  return {
    ...base,
    repository: { id: base.repositoryId, name: 'spring-launch', provider: 'local', origin: 'created', defaultBranch: 'main', targetBranch: 'main', externalUrl: null },
    baseBranch: 'main',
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

/** The eight gates of a Phase 5 pull request, every one passed (override by gate name). */
export function gates(overrides: Partial<Record<Gate['gate'], Partial<Gate>>> = {}): Gate[] {
  return QUALITY_GATES.map((gate) => ({
    gate,
    required: true,
    status: 'passed' as const,
    round: gate === 'security_review' || gate === 'qa_review' ? 0 : null,
    checkRunId: null,
    reviewId: null,
    release: null,
    releaseReviewId: null,
    durationMs: 1500,
    skipReason: null,
    ...overrides[gate],
  }));
}

export const policy = (overrides: Partial<QualityPolicyDto> = {}): QualityPolicyDto => ({ ...DEFAULT_QUALITY_POLICY, v: 1, ...overrides });

export function review(overrides: Partial<PullRequestReview> = {}): PullRequestReview {
  return {
    id: uuid(),
    pullRequestId: uuid(),
    kind: 'security',
    round: 0,
    headSha: sha('a'),
    verdict: 'passed',
    counts: zeroSeverities(),
    summary: 'Looked at the route.',
    skipReason: null,
    runId: uuid(),
    agent: { id: uuid(), name: 'Sam Security' },
    hasDocument: true,
    createdAt: at,
    ...overrides,
  };
}

/** A Phase 5 pull request: every gate passed unless overridden. */
export function phase5PullRequest(overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  return pullRequestDetail({
    prePhase5: false,
    gates: gates(),
    gatePolicy: policy(),
    reviewedHeadSha: sha('a'),
    ...overrides,
  });
}
