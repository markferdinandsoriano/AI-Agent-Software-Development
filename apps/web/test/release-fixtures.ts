import { DEFAULT_RELEASE_POLICY } from '@aico/shared';
import type {
  Deployment,
  EnvironmentDetail,
  EnvironmentListResponse,
  EnvironmentReleaseRef,
  EnvironmentSummary,
  ProductionReleaseApproval,
  ReleaseDetail,
  ReleaseReview,
  ReleaseSummary,
} from '@aico/shared';
import { at, uuid } from './project-fixtures';
import { checkRun, sha } from './repository-fixtures';

export const projectRef = { id: uuid(), name: 'Beacon', status: 'active' as const };

export function releaseSummary(overrides: Partial<ReleaseSummary> = {}): ReleaseSummary {
  return {
    id: uuid(),
    project: projectRef,
    taskId: uuid(),
    version: '0.1.0',
    candidate: 1,
    tag: 'v0.1.0-rc.1',
    finalTag: null,
    status: 'verifying',
    phase: 'smoke',
    waitingFor: null,
    commitSha: sha('c'),
    commitShort: 'ccccccc',
    verdict: null,
    inProduction: false,
    onStaging: false,
    imageAvailable: true,
    fixRound: 0,
    failureDetail: null,
    releasedAt: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

export function releaseRef(overrides: Partial<EnvironmentReleaseRef> = {}): EnvironmentReleaseRef {
  return { id: uuid(), version: '0.1.0', candidate: 1, tag: 'v0.1.0-rc.1', status: 'verified', imageRemoved: false, ...overrides };
}

export function deployment(overrides: Partial<Deployment> = {}): Deployment {
  return {
    id: uuid(),
    projectId: projectRef.id,
    environmentId: uuid(),
    environmentName: 'staging',
    release: releaseRef(),
    fromRelease: null,
    action: 'deploy',
    trigger: 'release_pipeline',
    status: 'succeeded',
    phase: null,
    requestedBy: null,
    approvalId: null,
    reason: null,
    failureDetail: null,
    notBefore: null,
    hasLog: true,
    logSizeBytes: 2048,
    durationMs: 12_000,
    startedAt: at,
    finishedAt: '2026-10-10T09:00:12.000Z',
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

export function releaseReview(overrides: Partial<ReleaseReview> = {}): ReleaseReview {
  return {
    id: uuid(),
    releaseId: uuid(),
    kind: 'security_readiness',
    candidate: 1,
    verdict: 'passed',
    counts: { critical: 0, high: 0, medium: 0, low: 0 },
    summary: 'Looks fine.',
    skipReason: null,
    runId: uuid(),
    agent: { id: uuid(), name: 'Sam Security' },
    hasDocument: true,
    createdAt: at,
    ...overrides,
  };
}

const releaseChecks = (headSha: string) =>
  (['install', 'build', 'lint', 'test', 'audit', 'package', 'smoke'] as const).map((step, i) =>
    checkRun({ step, headSha, trigger: 'release', createdAt: `2026-10-10T09:0${i}:00.000Z` }),
  );

export function releaseDetail(overrides: Partial<ReleaseDetail> = {}): ReleaseDetail {
  const base = releaseSummary();
  return {
    ...base,
    repository: { id: uuid(), name: 'beacon', provider: 'local', externalUrl: null, targetBranch: 'main' },
    baseReleaseId: null,
    changelog: { entries: [], totalCount: 0 },
    policy: { ...DEFAULT_RELEASE_POLICY, blockSeverity: 'high' },
    checkRuns: releaseChecks(base.commitSha),
    image: { imageId: `sha256:${'a'.repeat(64)}`, imageRef: 'localhost/aico-release/beacon:v0.1.0-rc.1', sizeBytes: 42 * 1024 * 1024, removedAt: null, hasManifest: true },
    reviews: [],
    verification: { health: 'passed', probes: 'passed', smoke: 'passed', securityReview: null, qaVerification: null },
    defectCounts: {
      byStatus: { open: 0, fixed: 0, accepted: 0, wont_fix: 0, obsolete: 0 },
      openBySeverity: { critical: 0, high: 0, medium: 0, low: 0 },
      blockingOpen: 0,
    },
    defects: [],
    deployments: [],
    approval: null,
    reports: [],
    cost: { reviewUsd: '0.000000' },
    ...overrides,
  };
}

export function environmentSummary(overrides: Partial<EnvironmentSummary> = {}): EnvironmentSummary {
  return {
    id: uuid(),
    project: projectRef,
    name: 'staging',
    status: 'running',
    health: 'healthy',
    healthCheckedAt: at,
    desiredState: 'running',
    port: 20001,
    url: 'http://4f1c2b0e9a8d4c7b8e6f5a4b3c2d1e0f-production.localhost:20001',
    currentRelease: releaseRef(),
    previousRelease: null,
    lastDeployment: { id: uuid(), action: 'deploy', trigger: 'release_pipeline', status: 'succeeded', createdAt: at, finishedAt: at },
    activeDeployment: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

export function environmentList(items: EnvironmentSummary[], overrides: Partial<EnvironmentListResponse> = {}): EnvironmentListResponse {
  return { items, capacity: { available: true, organizationRunning: items.filter((i) => i.desiredState === 'running').length, organizationMax: 6 }, freeze: { active: false, reason: null }, nextWindowStart: at, ...overrides };
}

export function environmentDetail(overrides: Partial<EnvironmentDetail> = {}): EnvironmentDetail {
  return { ...environmentSummary(), deployments: [], nextCursor: null, approverRole: 'ADMIN', freeze: { active: false, reason: null }, nextWindowStart: at, ...overrides };
}

export function productionApproval(overrides: Partial<ProductionReleaseApproval> = {}, payload: Partial<ProductionReleaseApproval['payload']> = {}): ProductionReleaseApproval {
  const releaseId = uuid();
  return {
    id: uuid(),
    kind: 'production_release',
    subjectType: 'task',
    subjectId: uuid(),
    projectId: projectRef.id,
    project: projectRef,
    task: null,
    deployment: null,
    status: 'pending',
    createdAt: at,
    decidedBy: null,
    decidedAt: null,
    reason: null,
    currentDefectStatuses: [],
    decisionBlockedReason: null,
    payload: {
      releaseId,
      version: '0.1.0',
      candidate: 2,
      tag: 'v0.1.0-rc.2',
      commitSha: sha('c'),
      imageId: `sha256:${'a'.repeat(64)}`,
      projectName: 'Beacon',
      repositoryProvider: 'local',
      trigger: 'release_pipeline',
      deploymentId: null,
      requestedBy: null,
      verdict: 'risk',
      policy: { productionApproval: 'risk_accepted', approverRole: 'ADMIN', separationOfDuties: false },
      askedBecause: 'accepted_risk',
      verification: { health: 'passed', probes: 'passed', smoke: 'passed', securityReview: 'passed', qaVerification: 'changes_requested' },
      defectsInScope: [],
      defectsInScopeCount: 0,
      openBlockingReleaseDefectIds: [],
      stagingUrl: 'http://4f1c2b0e9a8d4c7b8e6f5a4b3c2d1e0f-staging.localhost:20002',
      reportId: uuid(),
      reportVersion: 1,
      ...payload,
    },
    ...overrides,
  };
}
