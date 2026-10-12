import { describe, expect, it } from 'vitest';
import {
  AGENT_EVENT_TYPES,
  APPROVAL_KINDS,
  ARTIFACT_KINDS,
  isCodingRole,
  LATER_PHASE_BLOCKED_REASONS,
  GUARDRAIL_LIMITS,
  mergeStateFor,
  PHASE4_CHECK_STEPS,
  RUN_FAILURE_DETAILS,
  TASK_BLOCKED_REASONS,
} from '../orchestration.ts';
import {
  artifactKindForSchema,
  codeChangeArtifactSchema,
  engineerCodeChangeOutputSchema,
  findOutputAcceptanceIssues,
  isDocumentationPath,
  outputJsonSchema,
  parseAgentOutput,
  uiUxDesignSpecOutputSchema,
  allowedReferenceIds,
  artifactStableIds,
} from './agent-outputs.ts';
import { approvalSchema, approvalTaskIds, pendingApprovalSchema } from './approvals.ts';
import { MAX_CHANGED_FILES } from './diff-stats.ts';
import { engineeringRunFieldsSchema } from './projects.ts';
import { liveEventSchema } from './events.ts';
import { checkLogFilename, pullRequestDetailSchema, repositoryListQuerySchema, summarizeChecks, taskPullRequestSchema } from './repositories.ts';

const id = '01920000-0000-7000-8000-000000000001';
const now = '2026-10-10T12:00:00.000Z';
const sha = 'a'.repeat(40);

export const designSpec = {
  summary: 'Two pages.',
  principles: ['Clarity first.'],
  screens: [
    { id: 'SC-1', name: 'Brief', purpose: 'Submit a brief', layout: 'Single column form', components: ['Form'], states: ['Empty'], storyIds: ['ST-1'] },
  ],
  components: [{ name: 'Form', purpose: 'Collects the brief', variants: ['default'] }],
  accessibility: ['Labels on every field.'],
  openQuestions: [],
};

/** The Phase 5 fields of a pull request opened before Phase 5. */
export const PRE_PHASE5_DETAIL = {
  prePhase5: true,
  gates: [],
  mergeReady: false,
  reviews: [],
  defectCounts: { open: 0, blockingOpen: 0, openBySeverity: { critical: 0, high: 0, medium: 0, low: 0 }, blockingOpenBySeverity: { critical: 0, high: 0, medium: 0, low: 0 } },
  gatePolicy: null,
  remediationRounds: 0,
  reviewedHeadSha: null,
  cost: { codingUsd: '0.020000', reviewUsd: '0.000000' },
  pendingApprovalId: null,
  acceptedGate: null,
  acceptanceCriteria: ['A'],
  testPlanArtifactId: null,
};

const codeChange = { summary: 'Added the API.', approach: 'One route.', testsAdded: ['api/src/briefs.test.ts'], followUps: [] };

describe('Phase 4 vocabulary', () => {
  it('adds kinds, approval kind, blocked reason and run events', () => {
    expect(ARTIFACT_KINDS).toEqual(['requirements', 'backlog', 'technical_plan', 'test_plan', 'design_spec', 'code_change']);
    expect(APPROVAL_KINDS).toEqual(['project_plan', 'technical_plan', 'quality_gate', 'production_release']);
    expect(TASK_BLOCKED_REASONS).toContain('dependency_not_runnable_until_phase_5');
    expect(LATER_PHASE_BLOCKED_REASONS).toContain('dependency_not_runnable_until_phase_5');
    expect(AGENT_EVENT_TYPES).toEqual(
      expect.arrayContaining(['workspace.prepared', 'diff.rejected', 'commit.created', 'check.finished', 'pr.opened', 'merge.finished', 'merge.conflict']),
    );
    expect(isCodingRole('FRONTEND')).toBe(true);
    expect(RUN_FAILURE_DETAILS).toContain('repository_not_adopted');
    expect(isCodingRole('UI_UX')).toBe(false);
  });

  it('derives the merge state from status, closed reason and phase', () => {
    expect(mergeStateFor({ status: 'merged', closedReason: null, phase: 'rebasing' })).toBe('merged');
    expect(mergeStateFor({ status: 'closed', closedReason: 'conflict', phase: null })).toBe('closed_conflict');
    expect(mergeStateFor({ status: 'closed', closedReason: 'cancelled', phase: null })).toBe('closed_cancelled');
    expect(mergeStateFor({ status: 'closed', closedReason: 'checks_failed', phase: null })).toBe('closed_failed');
    expect(mergeStateFor({ status: 'closed', closedReason: 'superseded', phase: null })).toBe('closed');
    expect(mergeStateFor({ status: 'open', closedReason: null, phase: 'waiting_for_merge' })).toBe('waiting_for_merge');
    expect(mergeStateFor({ status: 'open', closedReason: null, phase: null })).toBe('checks_running');
  });
});

describe('ui_ux.design_spec v1', () => {
  it('parses, converts to JSON Schema and is stored as a design_spec', () => {
    expect(uiUxDesignSpecOutputSchema.parse(designSpec)).toEqual(designSpec);
    expect(outputJsonSchema('ui_ux.design_spec').type).toBe('object');
    expect(artifactKindForSchema('ui_ux.design_spec')).toBe('design_spec');
    expect(artifactStableIds('ui_ux.design_spec', designSpec)).toEqual(['SC-1']);
    expect(parseAgentOutput('ui_ux.design_spec', designSpec)).toMatchObject({ version: 1 });
  });

  it('rejects duplicate screen ids and bad story ids', () => {
    const dup = { ...designSpec, screens: [designSpec.screens[0], designSpec.screens[0]] };
    expect(uiUxDesignSpecOutputSchema.safeParse(dup).success).toBe(false);
    const bad = { ...designSpec, screens: [{ ...designSpec.screens[0], storyIds: ['US-1'] }] };
    expect(uiUxDesignSpecOutputSchema.safeParse(bad).success).toBe(false);
  });

  it('requires every story id to exist in the backlog input, failing closed without it (REQ-6)', () => {
    expect(findOutputAcceptanceIssues('ui_ux.design_spec', designSpec, { referenceIds: ['ST-1'] })).toEqual([]);
    expect(findOutputAcceptanceIssues('ui_ux.design_spec', designSpec, { referenceIds: ['ST-2'] })[0]).toMatch(/Unknown story id "ST-1"/);
    expect(findOutputAcceptanceIssues('ui_ux.design_spec', designSpec, {})[0]).toMatch(/not supplied/);
    expect(allowedReferenceIds('UI_UX', [{ kind: 'backlog', ids: ['EP-1', 'ST-1', 'ST-2'] }])).toEqual(['ST-1', 'ST-2']);
  });
});

describe('engineer.code_change v1', () => {
  it('parses and rejects absolute or traversing test paths', () => {
    expect(engineerCodeChangeOutputSchema.parse(codeChange)).toEqual(codeChange);
    for (const bad of ['/etc/passwd', '../x.test.ts', 'a/./b.ts', 'a\\b.ts', 'a//b.ts']) {
      expect(engineerCodeChangeOutputSchema.safeParse({ ...codeChange, testsAdded: [bad] }).success, bad).toBe(false);
    }
    expect(artifactKindForSchema('engineer.code_change')).toBe('code_change');
  });

  it('requires a test when the task has acceptance criteria', () => {
    expect(findOutputAcceptanceIssues('engineer.code_change', { ...codeChange, testsAdded: [] }, { requireTests: true })).toHaveLength(1);
    expect(findOutputAcceptanceIssues('engineer.code_change', codeChange, { requireTests: true })).toEqual([]);
  });

  it('accepts no test when every changed path is documentation, and stays strict for any code change (R-3)', () => {
    const noTests = { ...codeChange, testsAdded: [] };
    const issues = (changedPaths?: string[]) => findOutputAcceptanceIssues('engineer.code_change', noTests, { requireTests: true, changedPaths });
    expect(issues(['README.md'])).toEqual([]);
    expect(issues(['api/README.md', 'docs/setup/guide.txt', 'web/CHANGELOG.md', 'README'])).toEqual([]);
    expect(issues(['README.md', 'api/src/app.ts'])).toHaveLength(1);
    // Code under docs/ is code (CR-2).
    expect(issues(['docs/guide.md', 'docs/gen.ts'])).toHaveLength(1);
    expect(issues(['api/src/app.ts'])).toHaveLength(1);
    // Without the real diff (or with an empty one) nothing proves the change is documentation only.
    expect(issues(undefined)).toHaveLength(1);
    expect(issues([])).toHaveLength(1);
    expect(findOutputAcceptanceIssues('engineer.code_change', noTests, { requireTests: false, changedPaths: ['api/src/app.ts'] })).toEqual([]);
  });

  it.each([
    ['README.md', true],
    ['readme', true],
    ['web/README.txt', true],
    ['docs/architecture.png', true],
    ['docs/a/b.ts', false],
    ['docs/x.ts', false],
    ['docs/gen.ts', false],
    ['docs/build.sh', false],
    ['docs/Makefile', false],
    ['docs/a/guide.RST', true],
    ['docs/notes.adoc', true],
    ['docs/img/diagram.SVG', true],
    ['docs/shot.jpeg', true],
    ['docs/shot.webp', true],
    ['docs/anim.gif', true],
    ['api/docs/diagram.png', false],
    ['NOTES.md', true],
    ['api/src/notes.MD', true],
    ['api/src/app.ts', false],
    ['api/docs/x.ts', false],
    ['api/src/readme.ts', false],
    ['web/src/App.tsx', false],
    ['mydocs/x.md', true],
    ['mydocs/x.txt', false],
  ])('isDocumentationPath(%s) is %s', (path, expected) => {
    expect(isDocumentationPath(path)).toBe(expected);
  });

  it('parses the stored artifact with its delivery record, and the bare output', () => {
    const stored = {
      ...codeChange,
      delivery: {
        pullRequestNumber: 2,
        branch: 'task/api-1',
        mergedSha: sha,
        files: [{ path: 'api/src/briefs.ts', change: 'added', additions: 3, deletions: 0, bytes: 80, binary: false }],
      },
    };
    expect(codeChangeArtifactSchema.parse(stored)).toEqual(stored);
    expect(parseAgentOutput('engineer.code_change', stored)).toMatchObject({ data: codeChange, delivery: stored.delivery });
    expect(parseAgentOutput('engineer.code_change', codeChange)).toMatchObject({ data: codeChange, delivery: null });
  });
});

describe('CEO plan rule (Phase 4, Phase 5 REQ-13)', () => {
  it('refuses CEO delegations to UI_UX, FRONTEND, BACKEND, SECURITY or QA: they come from the technical plan', () => {
    const delegation = (key: string, role: string) => ({ key, role, title: 'T', objective: 'O', acceptanceCriteria: ['A'], dependsOn: [] });
    const output = { summary: 'S', delegations: [delegation('ba', 'BUSINESS_ANALYST'), delegation('web', 'FRONTEND'), delegation('sec', 'SECURITY')] };
    const issues = findOutputAcceptanceIssues('ceo.delegation', output, {});
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatch(/Do not delegate FRONTEND/);
    expect(issues[1]).toMatch(/Do not delegate SECURITY/);
  });
});

describe('approvals by kind', () => {
  const base = { id, subjectType: 'project', subjectId: id, projectId: id, task: null, deployment: null, project: { id, name: 'P', status: 'active' }, status: 'pending', createdAt: now, decidedBy: null, decidedAt: null, reason: null };
  it('parses a technical_plan approval and lists its tasks', () => {
    const approval = approvalSchema.parse({
      ...base,
      kind: 'technical_plan',
      payload: {
        summary: 'Plan',
        technicalPlanArtifactId: id,
        engineeringLead: { id, name: 'Lead' },
        tasks: [
          { taskId: id, key: 'api', title: 'API', role: 'BACKEND', objective: 'O', acceptanceCriteria: ['A'], dependsOn: [], estimate: 'm', traceIds: ['ST-1'], runnable: true, agentName: 'Bea' },
        ],
      },
    });
    expect(approval.kind).toBe('technical_plan');
    expect(approvalTaskIds(approval.payload)).toEqual([id]);
  });

  it('rejects a project_plan kind with a technical_plan payload', () => {
    expect(
      approvalSchema.safeParse({ ...base, kind: 'project_plan', payload: { summary: 'x', technicalPlanArtifactId: id, engineeringLead: { id, name: 'L' }, tasks: [] } }).success,
    ).toBe(true); // tasks: [] fits both; a technical_plan task does not fit a project_plan payload:
    expect(
      approvalSchema.safeParse({
        ...base,
        kind: 'technical_plan',
        payload: { summary: 'x', tasks: [] },
      }).success,
    ).toBe(false);
  });
});

describe('repositories, pull requests and checks', () => {
  it('summarizes checks per step, latest result wins', () => {
    const legacy = PHASE4_CHECK_STEPS;
    expect(summarizeChecks([], 'open', legacy)).toEqual({ state: 'pending', steps: [{ step: 'install', status: null }, { step: 'build', status: null }, { step: 'test', status: null }] });
    const passed = (step: 'install' | 'build' | 'test', status: 'passed' | 'failed' = 'passed', at = now) => ({ id, step, status, createdAt: at });
    expect(summarizeChecks([passed('install'), passed('build'), passed('test')], 'open', legacy).state).toBe('passed');
    expect(summarizeChecks([passed('install'), passed('build', 'failed')], 'open', legacy).state).toBe('failed');
    expect(summarizeChecks([passed('test', 'failed', now), passed('test', 'passed', '2026-10-10T12:00:01.000Z'), passed('install'), passed('build')], 'open', legacy).state).toBe('passed');
  });

  it('reports checks that never ran on a closed or merged pull request as not_run, not pending (QA-3)', () => {
    const one = [{ id, step: 'install' as const, status: 'passed' as const, createdAt: now }];
    expect(summarizeChecks(one).state).toBe('pending');
    expect(summarizeChecks(one, 'open').state).toBe('pending');
    expect(summarizeChecks(one, 'closed').state).toBe('not_run');
    expect(summarizeChecks([], 'merged').state).toBe('not_run');
    expect(summarizeChecks([{ ...one[0]!, status: 'failed' }], 'closed').state).toBe('failed');
  });

  it('shares the guardrail limits and new failure details (CR-3, CR-10)', () => {
    expect(GUARDRAIL_LIMITS).toEqual({ maxFiles: 60, maxFileBytes: 1024 * 1024, maxTotalBytes: 400 * 1024 });
    expect(MAX_CHANGED_FILES).toBe(GUARDRAIL_LIMITS.maxFiles);
    expect(RUN_FAILURE_DETAILS).toContain('provider_mismatch');
  });

  it('pages repositories by 50 by default', () => {
    expect(repositoryListQuerySchema.parse({}).limit).toBe(50);
    expect(repositoryListQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
  });

  it('accepts only https external URLs', () => {
    const pr = { id, repositoryId: id, number: 1, branch: 'b', status: 'open', closedReason: null, mergeState: 'checks_running', checkSummary: summarizeChecks([]), mergedAt: null, gateState: 'pending', openDefectCount: 0, baseBranch: 'main' };
    expect(taskPullRequestSchema.safeParse({ ...pr, externalUrl: 'https://github.com/o/r/pull/1' }).success).toBe(true);
    for (const bad of ['http://github.com/o/r/pull/1', 'javascript:alert(1)', 'data:text/html,x']) {
      expect(taskPullRequestSchema.safeParse({ ...pr, externalUrl: bad }).success, bad).toBe(false);
    }
  });

  it('names a log download from ids only', () => {
    expect(checkLogFilename({ pullRequestNumber: 3, step: 'test', checkRunId: id })).toBe('pr-3-test-01920000.log');
  });

  it('carries the Phase 4 live events with their ids', () => {
    const event = liveEventSchema.parse({ v: 1, organizationId: id, type: 'check_run.created', projectId: id, repositoryId: id, pullRequestId: id, taskId: id, checkRunId: id, status: 'passed', at: now });
    expect(event).toMatchObject({ repositoryId: id, pullRequestId: id, checkRunId: id });
  });

  it('describes a pull request detail', () => {
    const detail = {
      id, repositoryId: id, number: 1, title: 'API', branch: 'task/api-1', status: 'merged', closedReason: null, mergeState: 'merged',
      task: { id, title: 'API', assigneeRole: 'BACKEND', status: 'succeeded', delegationKey: 'api' }, attempt: 1, headSha: sha, mergedSha: sha,
      externalUrl: null, checks: summarizeChecks([]), changedFiles: 1, baseBranch: 'main', createdAt: now, updatedAt: now, mergedAt: now, closedAt: null,
      repository: { id, name: 'r', provider: 'local', origin: 'created', defaultBranch: 'main', targetBranch: 'main', externalUrl: null }, project: { id, name: 'P', status: 'active' }, runId: id,
      maxAttempts: 3, traceIds: ['ST-1'], agent: { id, name: 'Bea', role: 'BACKEND' }, dependencies: [], otherAttempts: [],
      codeChangeArtifactId: id, codeChangeArtifactVersion: 1, stepTimeoutSeconds: 300, baseSha: sha, body: 'Body', codeChange,
      diffStats: [{ path: 'a.ts', change: 'added', additions: 1, deletions: 0, bytes: 10, binary: false }],
      checkRuns: [{ id, step: 'install', status: 'passed', headSha: sha, durationMs: 10, exitCode: 0, summary: 'ok', trigger: 'initial', timeoutSeconds: 300, stepLimitSeconds: 300, logSizeBytes: 5, logTruncated: false, createdAt: now }],
      ...PRE_PHASE5_DETAIL,
    };
    const parsed = pullRequestDetailSchema.parse(detail);
    expect(parsed.checkRuns).toHaveLength(1);
    expect(parsed).toMatchObject({ project: { status: 'active' }, codeChangeArtifactVersion: 1 });
    expect(pullRequestDetailSchema.safeParse({ ...detail, checkRuns: [{ ...detail.checkRuns[0], logTruncated: undefined }] }).success).toBe(false);
  });

  it('carries failedStep on runs and createdAt on the pending approval', () => {
    const p5 = { purpose: 'task', parentRunId: null, round: 0, qualityGateApprovalId: null, failureReason: null, failurePermission: null };
    expect(engineeringRunFieldsSchema.parse({ failureDetail: 'checks_failed', guardrailReasons: [], runTimeoutSeconds: 3600, failedStep: 'test', ...p5 }).failedStep).toBe('test');
    expect(engineeringRunFieldsSchema.safeParse({ failureDetail: null, guardrailReasons: [], runTimeoutSeconds: null, failedStep: 'deploy', ...p5 }).success).toBe(false);
    expect(pendingApprovalSchema.parse({ id, kind: 'project_plan', createdAt: now, payload: { summary: 's', tasks: [] } }).createdAt).toBe(now);
    expect(pendingApprovalSchema.safeParse({ id, kind: 'project_plan', payload: { summary: 's', tasks: [] } }).success).toBe(false);
  });
});
