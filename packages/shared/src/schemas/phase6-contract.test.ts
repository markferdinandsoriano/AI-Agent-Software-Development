import { describe, expect, it } from 'vitest';
import {
  AGENT_EVENT_TYPES,
  APPROVAL_KINDS,
  APPROVAL_SUBJECT_TYPES,
  approvalNeeded,
  approvalSchema,
  AUDIT_ACTIONS,
  AUDIT_TARGET_TYPES,
  candidateTag,
  CHECK_RUN_TRIGGERS,
  CHECK_STEPS,
  DEFAULT_RELEASE_POLICY,
  DEFECT_SOURCES,
  DEPLOYMENT_STATUSES,
  DEPLOYMENTS_QUEUE,
  deploymentSchema,
  ENVIRONMENT_URL_PATTERN,
  environmentHostname,
  environmentSummarySchema,
  environmentUrl,
  ERROR_CODES,
  environmentListResponseSchema,
  finalTag,
  findOutputAcceptanceIssues,
  insideWindow,
  LIVE_EVENT_TYPES,
  nextReleaseVersion,
  nextWindowStart,
  organizationSettingsSchema,
  pendingApprovalSchema,
  PULL_REQUEST_CHECK_STEPS,
  qaReleaseVerificationOutputSchema,
  RELEASE_CHECK_STEPS,
  RELEASE_PHASES,
  RELEASE_STATUSES,
  RELEASE_TASK_KEY,
  releaseCheckLogFilename,
  releaseChangelogSchema,
  releasePolicySchema,
  releaseReportFilename,
  releaseReportQuerySchema,
  requestDeploymentBodySchema,
  RUN_FAILURE_DETAILS,
  RUN_PURPOSES,
  securityReleaseReviewOutputSchema,
  summarizeChecks,
  TASK_KINDS,
  technicalPlanTaskSchema,
  updateOrganizationSettingsBodySchema,
} from '../index.ts';

const id = '01920000-0000-7000-8000-000000000001';
const now = '2026-10-11T12:00:00.000Z';

describe('Phase 6 vocabulary (REQ-1)', () => {
  it('adds kinds, statuses, phases, steps, triggers, sources, purposes, details, events, codes and audit actions', () => {
    expect(TASK_KINDS).toEqual(['work', 'release']);
    expect(RELEASE_TASK_KEY).toBe('release');
    expect(RELEASE_STATUSES).toEqual(['building', 'build_failed', 'verifying', 'verification_failed', 'verified', 'released', 'rejected', 'superseded', 'cancelled', 'abandoned']);
    expect(RELEASE_PHASES).toContain('finalizing');
    expect(DEPLOYMENT_STATUSES).toEqual(['awaiting_approval', 'waiting', 'queued', 'running', 'succeeded', 'failed', 'rolled_back', 'cancelled', 'rejected']);
    expect(APPROVAL_KINDS).toContain('production_release');
    expect(APPROVAL_SUBJECT_TYPES).toContain('deployment');
    expect(CHECK_STEPS.slice(-2)).toEqual(['package', 'smoke']);
    expect(PULL_REQUEST_CHECK_STEPS).toEqual(['install', 'build', 'lint', 'test', 'audit', 'secrets']);
    expect(RELEASE_CHECK_STEPS).toEqual(['install', 'build', 'lint', 'test', 'audit', 'package', 'smoke']);
    expect(CHECK_RUN_TRIGGERS).toContain('release');
    expect(DEFECT_SOURCES).toEqual(expect.arrayContaining(['release_security_review', 'release_qa_verification', 'smoke']));
    expect(RUN_PURPOSES).toEqual(expect.arrayContaining(['release_security_review', 'release_qa_verification']));
    expect(RUN_FAILURE_DETAILS).toEqual(
      expect.arrayContaining(['release_build_failed', 'verification_failed', 'release_rejected', 'production_deploy_failed', 'deploy_infrastructure', 'release_image_missing']),
    );
    expect(AGENT_EVENT_TYPES).toEqual(
      expect.arrayContaining(['release.cut', 'release.checks_finished', 'release.packaged', 'deployment.started', 'deployment.switched', 'deployment.finished', 'release.verified', 'release.fix_round', 'release.released', 'release.skipped']),
    );
    expect(LIVE_EVENT_TYPES).toEqual(expect.arrayContaining(['release.status', 'environment.status', 'deployment.status', 'release_review.created']));
    expect(ERROR_CODES).toEqual(
      expect.arrayContaining([
        'DEPLOYMENT_IN_PROGRESS',
        'RELEASE_NOT_DEPLOYABLE',
        'RELEASE_IMAGE_MISSING',
        'ENVIRONMENT_CAPACITY',
        'RELEASE_TASK_EXISTS',
        'RELEASE_POLICY_DISABLED',
        'APPROVER_ROLE_REQUIRED',
        'SEPARATION_OF_DUTIES',
        'NOT_ENOUGH_APPROVERS',
      ]),
    );
    expect(DEPLOYMENTS_QUEUE).toBe('deployments');
    expect(Object.values(AUDIT_ACTIONS)).toEqual(
      expect.arrayContaining(['release.created_manually', 'deployment.requested', 'deployment.cancelled', 'environment.port_changed', 'organization.release_policy_updated', 'organization.scheduling_updated']),
    );
    expect(AUDIT_TARGET_TYPES).toEqual(expect.arrayContaining(['release', 'environment', 'deployment']));
  });

  it('keeps pull request check summaries on the six gate steps', () => {
    const summary = summarizeChecks(PULL_REQUEST_CHECK_STEPS.map((step, i) => ({ step, status: 'passed', createdAt: now, id: `${i}` })));
    expect(summary.state).toBe('passed');
    expect(summary.steps.map((s) => s.step)).toEqual([...PULL_REQUEST_CHECK_STEPS]);
  });
});

describe('release policy (REQ-13, AC-3)', () => {
  it('accepts the default and refuses out-of-range, malformed and unknown values', () => {
    expect(releasePolicySchema.parse(DEFAULT_RELEASE_POLICY)).toEqual(DEFAULT_RELEASE_POLICY);
    expect(DEFAULT_RELEASE_POLICY.productionApproval).toBe('risk_accepted');
    const window = { days: ['mon'], start: '22:00', end: '02:00' };
    const bad = [
      { ...DEFAULT_RELEASE_POLICY, maxFixRounds: 3 },
      { ...DEFAULT_RELEASE_POLICY, windows: Array.from({ length: 15 }, () => window) },
      { ...DEFAULT_RELEASE_POLICY, windows: [{ days: ['mon'], start: '10:00', end: '10:00' }] },
      { ...DEFAULT_RELEASE_POLICY, windows: [{ days: ['mon', 'mon'], start: '10:00', end: '11:00' }] },
      { ...DEFAULT_RELEASE_POLICY, windows: [{ days: [], start: '10:00', end: '11:00' }] },
      { ...DEFAULT_RELEASE_POLICY, windows: [{ days: ['mon'], start: '24:00', end: '11:00' }] },
      { ...DEFAULT_RELEASE_POLICY, freeze: { active: true, reason: null } },
      { ...DEFAULT_RELEASE_POLICY, freeze: { active: true, reason: '   ' } },
      { ...DEFAULT_RELEASE_POLICY, freeze: { active: false, reason: 'x'.repeat(301) } },
      { ...DEFAULT_RELEASE_POLICY, extra: true },
      { ...DEFAULT_RELEASE_POLICY, productionApproval: 'sometimes' },
      { ...DEFAULT_RELEASE_POLICY, approverRole: 'VIEWER' },
    ];
    for (const value of bad) expect(releasePolicySchema.safeParse(value).success, JSON.stringify(value).slice(0, 120)).toBe(false);
    expect(releasePolicySchema.parse({ ...DEFAULT_RELEASE_POLICY, freeze: { active: true, reason: ' Holiday ' }, windows: [window] }).freeze.reason).toBe('Holiday');
  });

  it('is part of the settings, with the run caps', () => {
    const settings = { dailyCostLimitUsd: null, requirePlanApproval: true, qualityPolicy: { v: 1, lint: true, audit: true, securityReview: true, qaReview: true, blockSeverity: 'high', maxRemediationRounds: 2 } };
    expect(organizationSettingsSchema.parse({ ...settings, releasePolicy: DEFAULT_RELEASE_POLICY, maxConcurrentRunsPerProject: 2, maxConcurrentRuns: null }).maxConcurrentRuns).toBeNull();
    expect(updateOrganizationSettingsBodySchema.safeParse({ maxConcurrentRunsPerProject: 9 }).success).toBe(false);
    expect(updateOrganizationSettingsBodySchema.safeParse({ maxConcurrentRuns: 0 }).success).toBe(false);
    expect(updateOrganizationSettingsBodySchema.parse({ maxConcurrentRuns: null })).toEqual({ maxConcurrentRuns: null });
    expect(updateOrganizationSettingsBodySchema.parse({ releasePolicy: { ...DEFAULT_RELEASE_POLICY, enabled: false } }).releasePolicy?.enabled).toBe(false);
  });
});

describe('deploy windows (REQ-75, AC-38)', () => {
  const night = [{ days: ['mon' as const], start: '22:00', end: '02:00' }];
  // 2026-10-12 is a Monday.
  it('is inclusive at the start, exclusive at the end, and wraps past midnight', () => {
    expect(nextWindowStart(night, new Date('2026-10-12T23:00:00Z')).toISOString()).toBe('2026-10-12T23:00:00.000Z');
    expect(nextWindowStart(night, new Date('2026-10-13T01:59:00Z')).toISOString()).toBe('2026-10-13T01:59:00.000Z');
    expect(nextWindowStart(night, new Date('2026-10-13T02:00:00Z')).toISOString()).toBe('2026-10-19T22:00:00.000Z');
    expect(nextWindowStart(night, new Date('2026-10-12T22:00:00Z')).toISOString()).toBe('2026-10-12T22:00:00.000Z');
    expect(nextWindowStart(night, new Date('2026-10-12T21:59:59Z')).toISOString()).toBe('2026-10-12T22:00:00.000Z');
  });

  it('wraps Sunday into Monday and is now when there are no windows', () => {
    const sunday = [{ days: ['sun' as const], start: '23:00', end: '01:00' }];
    expect(insideWindow(sunday, new Date('2026-10-12T00:30:00Z'))).toBe(true);
    expect(nextWindowStart(sunday, new Date('2026-10-12T01:00:00Z')).toISOString()).toBe('2026-10-18T23:00:00.000Z');
    const at = new Date('2026-10-14T10:00:00Z');
    expect(nextWindowStart([], at)).toBe(at);
    expect(insideWindow([], at)).toBe(true);
  });
});

describe('production approval rule (REQ-65, AC-32)', () => {
  it('follows the decision table', () => {
    expect(approvalNeeded('always', { openBlocking: 0, otherRisk: 0 })).toEqual({ needed: true, askedBecause: 'always' });
    expect(approvalNeeded('always', { openBlocking: 1, otherRisk: 0 })).toEqual({ needed: true, askedBecause: 'open_release_defects' });
    expect(approvalNeeded('always', { openBlocking: 0, otherRisk: 2 })).toEqual({ needed: true, askedBecause: 'accepted_risk' });
    expect(approvalNeeded('risk_accepted', { openBlocking: 1, otherRisk: 3 })).toEqual({ needed: true, askedBecause: 'open_release_defects' });
    expect(approvalNeeded('risk_accepted', { openBlocking: 0, otherRisk: 1 })).toEqual({ needed: true, askedBecause: 'accepted_risk' });
    expect(approvalNeeded('risk_accepted', { openBlocking: 0, otherRisk: 0 })).toEqual({ needed: false });
    expect(approvalNeeded('never', { openBlocking: 1, otherRisk: 0 })).toEqual({ needed: true, askedBecause: 'open_release_defects' });
    expect(approvalNeeded('never', { openBlocking: 0, otherRisk: 5 })).toEqual({ needed: false });
  });
});

describe('versions and tags (A-38)', () => {
  it('starts at 0.1.0, patches after fix-only releases and bumps the minor otherwise', () => {
    expect(nextReleaseVersion(null, false)).toBe('0.1.0');
    expect(nextReleaseVersion('0.1.0', true)).toBe('0.1.1');
    expect(nextReleaseVersion('0.1.1', false)).toBe('0.2.0');
    expect(() => nextReleaseVersion('v1', false)).toThrow();
    expect(candidateTag('0.1.0', 2)).toBe('v0.1.0-rc.2');
    expect(finalTag('0.1.0')).toBe('v0.1.0');
    expect(releaseCheckLogFilename({ version: '0.1.0', candidate: 1, step: 'test', checkRunId: id })).toBe('release-0.1.0-rc1-test-01920000.log');
    expect(releaseReportFilename({ projectName: 'Todo App!', version: '0.1.0', candidate: 2, reportVersion: 1, format: 'md' })).toBe('todo-app-v0.1.0-rc2-report-1.md');
  });

  it('names the earlier commits a changelog did not read, absent on older releases', () => {
    expect(releaseChangelogSchema.parse({ entries: [], totalCount: 0 })).toEqual({ entries: [], totalCount: 0 });
    expect(releaseChangelogSchema.parse({ entries: [], totalCount: 3, omittedEarlierCommits: 41 }).omittedEarlierCommits).toBe(41);
    expect(releaseChangelogSchema.safeParse({ entries: [], totalCount: 0, omittedEarlierCommits: 0 }).success).toBe(false);
    expect(releaseChangelogSchema.safeParse({ entries: [], totalCount: 0, omittedEarlierCommits: 1.5 }).success).toBe(false);
  });
});

describe('release review outputs (REQ-53, REQ-54, AC-28)', () => {
  const security = { summary: 'OK', scope: ['headers'], findings: [], previousDefects: [], residualRisks: [] };
  const finding = { id: 'RS-1', severity: 'high', category: 'release_configuration', path: 'api/src/app.ts', line: 2, title: 'T', description: 'D', recommendation: 'R' };
  const qa = {
    summary: 'OK',
    criteria: [
      { traceId: 'FR-1', status: 'verified', evidence: [{ kind: 'smoke_test', ref: 'health > answers' }, { kind: 'test_case', ref: 'TC-1' }, { kind: 'unit_test', ref: 'api/src/app.test.ts' }], notes: '' },
      { traceId: 'ST-1', status: 'not_testable', evidence: [], notes: 'Manual only.' },
    ],
    findings: [],
    previousDefects: [],
  };
  const ctx = {
    trackedFiles: new Map([
      ['api/src/app.ts', 10],
      ['api/src/app.test.ts', 12],
    ]),
    traceIds: ['FR-1', 'ST-1', 'NFR-1'],
    mustIds: ['FR-1', 'ST-1'],
    smokeTests: ['health > answers'],
    testCaseIds: ['TC-1'],
    openDefectIds: [],
  };

  it('has no verdict field and bounded findings', () => {
    expect(securityReleaseReviewOutputSchema.parse({ ...security, findings: [finding] }).findings).toHaveLength(1);
    expect(securityReleaseReviewOutputSchema.safeParse({ ...security, verdict: 'passed' }).success).toBe(false);
    expect(securityReleaseReviewOutputSchema.safeParse({ ...security, findings: Array.from({ length: 31 }, (_, i) => ({ ...finding, id: `RS-${i + 1}` })) }).success).toBe(false);
    expect(qaReleaseVerificationOutputSchema.safeParse({ ...qa, verdict: 'passed' }).success).toBe(false);
    expect(qaReleaseVerificationOutputSchema.parse(qa).criteria).toHaveLength(2);
  });

  it('checks paths, every must id exactly once, evidence refs and earlier defects', () => {
    expect(findOutputAcceptanceIssues('qa.release_verification', qa, { releaseReview: ctx })).toEqual([]);
    expect(findOutputAcceptanceIssues('security.release_review', { ...security, findings: [finding] }, { releaseReview: ctx })).toEqual([]);
    const issues = findOutputAcceptanceIssues(
      'qa.release_verification',
      {
        ...qa,
        criteria: [
          qa.criteria[0],
          qa.criteria[0],
          { traceId: 'FR-9', status: 'verified', evidence: [{ kind: 'smoke_test', ref: 'nope' }, { kind: 'test_case', ref: 'TC-9' }, { kind: 'unit_test', ref: 'api/src/app.ts' }, { kind: 'code', ref: 'gone.ts' }], notes: '' },
          { traceId: 'NFR-1', status: 'not_testable', evidence: [], notes: ' ' },
        ],
        findings: [{ id: 'RQ-1', severity: 'low', category: 'other', path: 'missing.ts', title: 'T', description: 'D', recommendation: 'R' }],
      },
      { releaseReview: ctx },
    );
    expect(issues.join('\n')).toMatch(/"FR-1" is listed more than once/);
    expect(issues.join('\n')).toMatch(/Unknown id "FR-9"/);
    expect(issues.join('\n')).toMatch(/Unknown smoke test "nope"/);
    expect(issues.join('\n')).toMatch(/Unknown test case "TC-9"/);
    expect(issues).toContain('criteria.2.traceId: Unknown id "FR-9" (not among the requirement and story ids sent to you; use one of: "FR-1", "ST-1", "NFR-1").');
    expect(issues).toContain('criteria.2.evidence.0.ref: Unknown smoke test "nope" (not among the parsed smoke results; use one of: "health > answers").');
    expect(issues).toContain('criteria.2.evidence.1.ref: Unknown test case "TC-9" (not in the test plan; use one of: "TC-1").');
    expect(issues.join('\n')).toMatch(/not a tracked test file/);
    expect(issues.join('\n')).toMatch(/"gone.ts" is not a tracked file/);
    expect(issues.join('\n')).toMatch(/must id "ST-1" is missing/);
    expect(issues.join('\n')).toMatch(/not testable/);
    expect(issues.join('\n')).toMatch(/"missing.ts" is not a tracked file/);
    expect(findOutputAcceptanceIssues('security.release_review', { ...security, findings: [{ ...finding, line: 11 }] }, { releaseReview: ctx })[0]).toMatch(/past the end/);
    expect(findOutputAcceptanceIssues('security.release_review', security, {})[0]).toMatch(/cannot be checked/);
    expect(findOutputAcceptanceIssues('security.release_review', security, { releaseReview: { ...ctx, openDefectIds: [id] } })[0]).toMatch(/missing; list every defect/);
  });
});

describe('approvals and the technical plan (REQ-12, A-24)', () => {
  const payload = {
    releaseId: id,
    version: '0.1.0',
    candidate: 1,
    tag: 'v0.1.0-rc.1',
    commitSha: 'a'.repeat(40),
    imageId: `sha256:${'b'.repeat(64)}`,
    projectName: 'P',
    repositoryProvider: 'local',
    trigger: 'release_pipeline',
    deploymentId: null,
    requestedBy: null,
    verdict: 'passed',
    policy: { productionApproval: 'risk_accepted', approverRole: 'ADMIN', separationOfDuties: false },
    askedBecause: 'accepted_risk',
    verification: { health: 'passed', probes: 'passed', smoke: 'passed', securityReview: 'passed', qaVerification: 'passed' },
    defectsInScope: [{ defectId: id, source: 'security_review', severity: 'high', title: 'T', status: 'accepted', blocking: true, release: false }],
    defectsInScopeCount: 1,
    openBlockingReleaseDefectIds: [],
    stagingUrl: 'http://127.0.0.1:20001',
    reportId: id,
    reportVersion: 1,
  };
  const base = { id, subjectType: 'task', subjectId: id, projectId: id, task: { id, title: 'Release' }, deployment: null, project: { id, name: 'P', status: 'active' }, status: 'pending', createdAt: now, decidedBy: null, decidedAt: null, reason: null };

  it('parses the production_release kind and the pending summary', () => {
    const approval = approvalSchema.parse({ ...base, kind: 'production_release', payload, currentDefectStatuses: [], decisionBlockedReason: null });
    expect(approval.kind).toBe('production_release');
    expect(pendingApprovalSchema.parse({ id, kind: 'production_release', createdAt: now, payload }).kind).toBe('production_release');
    expect(approvalSchema.safeParse({ ...base, kind: 'production_release', payload: { ...payload, stagingUrl: 'http://localhost:20001' }, currentDefectStatuses: [], decisionBlockedReason: null }).success).toBe(false);
    // S6-2: new snapshots carry the environment's own hostname; snapshots written before it keep parsing.
    const staged = environmentUrl(id, 'staging', 20001);
    expect(pendingApprovalSchema.parse({ id, kind: 'production_release', createdAt: now, payload: { ...payload, stagingUrl: staged } }).payload).toMatchObject({ stagingUrl: staged });
    expect(pendingApprovalSchema.safeParse({ id, kind: 'production_release', createdAt: now, payload: { ...payload, stagingUrl: 'http://evil.localhost:20001' } }).success).toBe(false);
  });

  it('lists the release task in the technical plan with its own role only', () => {
    const task = { taskId: id, key: 'release', title: 'Release the project', role: 'ENGINEERING_LEAD', objective: 'O', acceptanceCriteria: [], dependsOn: ['api'], estimate: null, traceIds: [], runnable: true, agentName: 'Lead' };
    expect(technicalPlanTaskSchema.parse({ ...task, kind: 'release' }).kind).toBe('release');
    expect(technicalPlanTaskSchema.safeParse(task).success).toBe(false);
    expect(technicalPlanTaskSchema.safeParse({ ...task, kind: 'work', role: 'BACKEND' }).success).toBe(true);
    expect(technicalPlanTaskSchema.parse({ ...task, role: 'BACKEND' }).kind).toBe('work');
    expect(technicalPlanTaskSchema.safeParse({ ...task, kind: 'release', role: 'BACKEND' }).success).toBe(false);
  });
});

describe('deployments and environments (REQ-105–107)', () => {
  it('requires a release for deploy and refuses one otherwise', () => {
    expect(requestDeploymentBodySchema.parse({ action: 'deploy', releaseId: id }).releaseId).toBe(id);
    expect(requestDeploymentBodySchema.safeParse({ action: 'deploy' }).success).toBe(false);
    expect(requestDeploymentBodySchema.safeParse({ action: 'rollback', releaseId: id }).success).toBe(false);
    expect(requestDeploymentBodySchema.safeParse({ action: 'stop', reason: '' }).success).toBe(false);
    expect(requestDeploymentBodySchema.safeParse({ action: 'start', extra: 1 }).success).toBe(false);
  });

  it('parses a deployment and an environment page with the capacity line', () => {
    const deployment = deploymentSchema.parse({
      id,
      projectId: id,
      environmentId: id,
      environmentName: 'production',
      release: { id, version: '0.1.0', candidate: 1, tag: 'v0.1.0-rc.1', status: 'verified', imageRemoved: false },
      fromRelease: null,
      action: 'deploy',
      trigger: 'manual',
      status: 'awaiting_approval',
      phase: null,
      requestedBy: { id, name: 'Owner' },
      approvalId: id,
      reason: null,
      failureDetail: null,
      notBefore: null,
      hasLog: false,
      logSizeBytes: null,
      durationMs: null,
      startedAt: null,
      finishedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    expect(deployment.status).toBe('awaiting_approval');
    // S6-10: whether this organization may start another environment, and its own count and quota; nothing host-wide.
    const page = environmentListResponseSchema.parse({ items: [], capacity: { available: true, organizationRunning: 1, organizationMax: 3 }, freeze: { active: false, reason: null }, nextWindowStart: now });
    expect(page.capacity).toEqual({ available: true, organizationRunning: 1, organizationMax: 3 });
    expect(environmentListResponseSchema.safeParse({ items: [], capacity: { running: 1, max: 6 }, freeze: { active: false, reason: null }, nextWindowStart: now }).success).toBe(false);
    expect(environmentListResponseSchema.safeParse({ items: [], capacity: { available: true, organizationRunning: 1, organizationMax: 3, running: 4 }, freeze: { active: false, reason: null }, nextWindowStart: now }).success).toBe(false);
  });

  it('names every environment by its own *.localhost hostname on its port (S6-2)', () => {
    const projectId = '01920000-0000-7000-8000-00000000abcd';
    const other = '01920000-0000-7000-8000-00000000abce';
    expect(environmentHostname(projectId, 'staging')).toBe('0192000000007000800000000000abcd-staging.localhost');
    expect(environmentUrl(projectId, 'production', 20001)).toBe(`http://${projectId.replace(/-/g, '')}-production.localhost:20001`);
    // Stable, DNS-safe (one label of at most 63 characters, lowercase letters, digits and hyphens) and unique.
    for (const name of ['staging', 'production'] as const) {
      const label = environmentHostname(projectId, name).replace(/\.localhost$/, '');
      expect(label).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
      expect(environmentHostname(projectId, name)).toBe(environmentHostname(projectId, name));
    }
    expect(new Set([environmentHostname(projectId, 'staging'), environmentHostname(projectId, 'production'), environmentHostname(other, 'staging'), environmentHostname(other, 'production')]).size).toBe(4);
    expect(environmentHostname(projectId.toUpperCase(), 'staging')).toBe(environmentHostname(projectId, 'staging'));
    expect(() => environmentHostname('not-a-uuid', 'staging')).toThrow();
    expect(ENVIRONMENT_URL_PATTERN.test(environmentUrl(projectId, 'staging', 20001))).toBe(true);
    for (const url of ['http://127.0.0.1:20001', 'http://localhost:20001', `http://${projectId.replace(/-/g, '')}-staging.localhost`, `https://${projectId.replace(/-/g, '')}-staging.localhost:20001`]) {
      expect(ENVIRONMENT_URL_PATTERN.test(url), url).toBe(false);
    }
    const summary = {
      id,
      project: { id: projectId, name: 'P', status: 'active' },
      name: 'staging',
      status: 'running',
      health: 'healthy',
      healthCheckedAt: now,
      desiredState: 'running',
      port: 20001,
      url: environmentUrl(projectId, 'staging', 20001),
      currentRelease: null,
      previousRelease: null,
      lastDeployment: null,
      activeDeployment: null,
      createdAt: now,
      updatedAt: now,
    };
    expect(environmentSummarySchema.parse(summary).url).toBe(summary.url);
    expect(environmentSummarySchema.safeParse({ ...summary, url: 'http://127.0.0.1:20001' }).success).toBe(false);
  });

  it('reads report queries', () => {
    expect(releaseReportQuerySchema.parse({})).toEqual({ format: 'json' });
    expect(releaseReportQuerySchema.parse({ format: 'md', version: '2' })).toEqual({ format: 'md', version: 2 });
    expect(releaseReportQuerySchema.safeParse({ format: 'html' }).success).toBe(false);
  });
});
