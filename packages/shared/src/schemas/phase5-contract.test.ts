import { describe, expect, it } from 'vitest';
import {
  AGENT_EVENT_TYPES,
  CHECK_STEPS,
  CODING_ROLES,
  DEFAULT_QUALITY_POLICY,
  DEFAULT_RELEASE_POLICY,
  GUARDRAIL_REASON_CODES,
  isRetryableTask,
  isTestPath,
  mergeStateFor,
  QUALITY_GATE_STOP_REASONS,
  QUALITY_GATES,
  type QualityPolicy,
  RUN_FAILURE_DETAILS,
  RUN_STATUSES,
  SANDBOX_STEPS,
  severityAtLeast,
} from '../orchestration.ts';
import {
  codeChangeArtifactSchema,
  engineerCodeChangeOutputSchema,
  findOutputAcceptanceIssues,
  missingTestTitle,
  outputJsonSchema,
  parseAgentOutput,
  qaReviewOutputSchema,
  qaTestPlanOutputSchema,
  reviewDefectIdentity,
  securityReviewOutputSchema,
} from './agent-outputs.ts';
import { approvalSchema, approveApprovalBodySchema, approvalTaskIds, pendingApprovalSchema } from './approvals.ts';
import { ERROR_CODES } from './common.ts';
import { defectDetailSchema, defectListQuerySchema, defectListResponseSchema, resolveDefectBodySchema } from './defects.ts';
import { liveEventSchema } from './events.ts';
import { organizationSettingsSchema, updateOrganizationSettingsBodySchema } from './organization.ts';
import { qualityPolicySchema } from './quality.ts';
import { deriveGate, type DeriveGateInput, type GateCheckRunInput, type GateReviewInput, summarizeChecks } from './repositories.ts';
import { reviewDetailSchema } from './reviews.ts';

const id = '01920000-0000-7000-8000-000000000001';
const id2 = '01920000-0000-7000-8000-000000000002';
const now = '2026-10-11T12:00:00.000Z';
const head = 'a'.repeat(40);
const rebased = 'b'.repeat(40);

describe('Phase 5 vocabulary (REQ-1)', () => {
  it('extends the check steps, phases, statuses, details, reasons and events', () => {
    expect(CHECK_STEPS).toEqual(['install', 'build', 'lint', 'test', 'audit', 'secrets', 'package', 'smoke']);
    expect(SANDBOX_STEPS).toEqual(['install', 'build', 'lint', 'test']);
    expect(QUALITY_GATES).toEqual(['install', 'build', 'lint', 'test', 'audit', 'secrets', 'security_review', 'qa_review']);
    expect(CODING_ROLES).toEqual(['FRONTEND', 'BACKEND', 'SECURITY', 'QA']);
    expect(RUN_STATUSES).toContain('needs_input');
    expect(RUN_FAILURE_DETAILS).toEqual(expect.arrayContaining(['review_unavailable', 'review_invalid', 'gate_rejected']));
    expect(GUARDRAIL_REASON_CODES).toEqual(expect.arrayContaining(['secret_detected', 'outside_role_scope', 'binary_file']));
    expect(QUALITY_GATE_STOP_REASONS).toEqual(['rounds_exhausted', 'not_remediable', 'agent_budget', 'org_budget', 'time_exhausted']);
    expect(AGENT_EVENT_TYPES).toEqual(
      expect.arrayContaining(['secrets.scanned', 'audit.finished', 'review.started', 'review.finished', 'defects.recorded', 'remediation.started', 'gate.decided']),
    );
    expect(ERROR_CODES).toContain('DEFECT_DECIDED_BY_APPROVAL');
    expect(mergeStateFor({ status: 'closed', closedReason: 'gate_rejected', phase: null })).toBe('closed_gate_rejected');
    expect(mergeStateFor({ status: 'open', closedReason: null, phase: 'awaiting_decision' })).toBe('awaiting_decision');
  });

  it('retries the extension reasons (the extra rules live in the control)', () => {
    for (const reason of ['no_eligible_agent', 'role_not_runnable_until_phase_5', 'dependency_not_runnable_until_phase_5'] as const) {
      expect(isRetryableTask({ status: 'blocked', blockedReason: reason })).toBe(true);
    }
    expect(isRetryableTask({ status: 'blocked', blockedReason: 'dependency_not_satisfiable' })).toBe(false);
  });

  it('orders severities and recognizes test paths', () => {
    expect(severityAtLeast('critical', 'high')).toBe(true);
    expect(severityAtLeast('medium', 'high')).toBe(false);
    expect(severityAtLeast('low', 'low')).toBe(true);
    for (const path of ['api/src/x.test.ts', 'web/src/a.spec.tsx', 'web/__tests__/a.tsx', 'api/__fixtures__/f.json', 'x/__mocks__/m.ts', 'test-utils/h.ts']) {
      expect(isTestPath(path), path).toBe(true);
    }
    for (const path of ['api/src/index.ts', 'docs/plan.md', 'testing/x.ts', 'api/src/contest.ts']) expect(isTestPath(path), path).toBe(false);
  });

  it('carries the new live events with ids only', () => {
    expect(liveEventSchema.parse({ v: 1, organizationId: id, type: 'defect.status', projectId: id, pullRequestId: id, taskId: id, defectId: id, status: 'open', at: now }).defectId).toBe(id);
    expect(liveEventSchema.parse({ v: 1, organizationId: id, type: 'review.created', projectId: id, pullRequestId: id, taskId: id, reviewId: id, status: 'passed', at: now }).reviewId).toBe(id);
  });
});

describe('quality policy (REQ-8)', () => {
  it('is strict, bounded, and part of the settings', () => {
    expect(qualityPolicySchema.parse(DEFAULT_QUALITY_POLICY)).toEqual(DEFAULT_QUALITY_POLICY);
    expect(qualityPolicySchema.safeParse({ ...DEFAULT_QUALITY_POLICY, maxRemediationRounds: 4 }).success).toBe(false);
    expect(qualityPolicySchema.safeParse({ ...DEFAULT_QUALITY_POLICY, extra: true }).success).toBe(false);
    expect(qualityPolicySchema.safeParse({ ...DEFAULT_QUALITY_POLICY, blockSeverity: 'severe' }).success).toBe(false);
    expect(qualityPolicySchema.safeParse({ ...DEFAULT_QUALITY_POLICY, v: 2 }).success).toBe(false);
    const { lint: _lint, ...partial } = DEFAULT_QUALITY_POLICY;
    expect(updateOrganizationSettingsBodySchema.safeParse({ qualityPolicy: partial }).success).toBe(false);
    expect(updateOrganizationSettingsBodySchema.parse({ qualityPolicy: { ...DEFAULT_QUALITY_POLICY, lint: false } }).qualityPolicy?.lint).toBe(false);
    expect(organizationSettingsSchema.parse({ dailyCostLimitUsd: null, requirePlanApproval: true, qualityPolicy: DEFAULT_QUALITY_POLICY, releasePolicy: DEFAULT_RELEASE_POLICY, maxConcurrentRunsPerProject: 2, maxConcurrentRuns: null }).qualityPolicy.blockSeverity).toBe('high');
  });
});

describe('deriveGate (REQ-28, AC-22)', () => {
  const check = (step: GateCheckRunInput['step'], status: GateCheckRunInput['status'] = 'passed', sha = head, at = now): GateCheckRunInput => ({
    id: `${step}-${sha.slice(0, 2)}-${at}`,
    step,
    status,
    headSha: sha,
    durationMs: 1000,
    createdAt: at,
  });
  const review = (kind: GateReviewInput['kind'], verdict: GateReviewInput['verdict'] = 'passed', round = 0, sha = head): GateReviewInput => ({
    id: `${kind}-${round}`,
    kind,
    round,
    headSha: sha,
    verdict,
    skipReason: verdict === 'skipped' ? 'docs_only' : null,
    createdAt: now,
  });
  const all = (sha = head) => (['install', 'build', 'lint', 'test', 'audit', 'secrets'] as const).map((s) => check(s, 'passed', sha));
  const input = (over: Partial<DeriveGateInput> = {}): DeriveGateInput => ({
    policy: DEFAULT_QUALITY_POLICY,
    templateVersion: 2,
    headSha: head,
    reviewedHeadSha: head,
    checkRuns: all(),
    reviews: [review('security'), review('qa')],
    blockingOpenCount: 0,
    approvedQualityGateHeadSha: null,
    docsOnly: false,
    ...over,
  });
  const status = (result: ReturnType<typeof deriveGate>, gate: string) => result.gates.find((g) => g.gate === gate);

  it('returns the eight gates in the fixed order; every gate passed is merge-ready', () => {
    const result = deriveGate(input());
    expect(result.gates.map((g) => g.gate)).toEqual([...QUALITY_GATES]);
    expect(result.gates.every((g) => g.required && g.status === 'passed')).toBe(true);
    expect(result.mergeReady).toBe(true);
    expect(status(result, 'install')).toMatchObject({ checkRunId: expect.any(String), durationMs: 1000, round: null });
    expect(status(result, 'security_review')).toMatchObject({ reviewId: 'security-0', round: 0 });
  });

  it('install, build, test and secrets are always required; a missing result is pending', () => {
    const off: QualityPolicy = { ...DEFAULT_QUALITY_POLICY, lint: false, audit: false, securityReview: false, qaReview: false };
    const result = deriveGate(input({ policy: off, checkRuns: [check('install'), check('build'), check('test')], reviews: [] }));
    expect(result.gates.filter((g) => g.required).map((g) => g.gate)).toEqual(['install', 'build', 'test', 'secrets']);
    expect(status(result, 'secrets')!.status).toBe('pending');
    expect(result.mergeReady).toBe(false);
    for (const gate of ['lint', 'audit', 'security_review', 'qa_review']) expect(status(result, gate)).toMatchObject({ required: false, status: 'skipped', skipReason: 'policy_off' });
    expect(deriveGate(input({ policy: off, reviews: [] })).mergeReady).toBe(true);
  });

  it('skips lint on template v1 and a missing lint result on template v2 is pending', () => {
    const v1 = deriveGate(input({ templateVersion: 1, checkRuns: all().filter((c) => c.step !== 'lint') }));
    expect(status(v1, 'lint')).toMatchObject({ required: false, status: 'skipped', skipReason: 'template_v1' });
    expect(v1.mergeReady).toBe(true);
    const v2 = deriveGate(input({ checkRuns: all().filter((c) => c.step !== 'lint') }));
    expect(status(v2, 'lint')!.status).toBe('pending');
    expect(v2.mergeReady).toBe(false);
  });

  it('ADR 0020: a linked repository (no template version) lints only when it has a lint script', () => {
    const noScript = deriveGate(input({ templateVersion: null, checkCapabilities: { lint: false }, checkRuns: all().filter((c) => c.step !== 'lint') }));
    expect(status(noScript, 'lint')).toMatchObject({ required: false, status: 'skipped', skipReason: 'script_missing' });
    expect(noScript.mergeReady).toBe(true);
    expect(status(deriveGate(input({ templateVersion: null, checkCapabilities: null })), 'lint')).toMatchObject({ skipReason: 'script_missing' });
    const withScript = deriveGate(input({ templateVersion: null, checkCapabilities: { lint: true }, checkRuns: all().filter((c) => c.step !== 'lint') }));
    expect(status(withScript, 'lint')).toMatchObject({ required: true, status: 'pending' });
    expect(withScript.mergeReady).toBe(false);
  });

  it('skips reviews of a documentation-only change', () => {
    const result = deriveGate(input({ docsOnly: true, reviews: [review('security', 'skipped'), review('qa', 'skipped')] }));
    expect(status(result, 'qa_review')).toMatchObject({ required: false, status: 'skipped', skipReason: 'docs_only' });
    expect(result.mergeReady).toBe(true);
  });

  it('counts the latest result per step and the latest round per review', () => {
    const result = deriveGate(input({ checkRuns: [...all(), check('test', 'failed', head, '2026-10-11T11:00:00.000Z')], reviews: [review('security', 'changes_requested', 0), review('security', 'passed', 1), review('qa')] }));
    expect(status(result, 'test')!.status).toBe('passed');
    expect(status(result, 'security_review')).toMatchObject({ status: 'passed', round: 1 });
    const failing = deriveGate(input({ reviews: [review('security', 'changes_requested', 1), review('qa')] }));
    expect(status(failing, 'security_review')!.status).toBe('changes_requested');
    expect(failing.mergeReady).toBe(false);
  });

  it('an open blocking defect is not merge-ready', () => {
    expect(deriveGate(input({ blockingOpenCount: 1 })).mergeReady).toBe(false);
  });

  it('a rebased head counts sandbox gates on the new head and audit, secrets and reviews on the reviewed head', () => {
    const sandbox = (['install', 'build', 'lint', 'test'] as const).map((s) => check(s, 'passed', rebased, '2026-10-11T12:05:00.000Z'));
    const result = deriveGate(input({ headSha: rebased, checkRuns: [...all(), ...sandbox] }));
    expect(result.mergeReady).toBe(true);
    expect(status(result, 'audit')!.checkRunId).toContain(head.slice(0, 2));
    expect(status(result, 'install')!.checkRunId).toContain(rebased.slice(0, 2));
    expect(deriveGate(input({ headSha: rebased })).mergeReady).toBe(false);
  });

  it('an approved quality gate naming the reviewed head is merge-ready when the sandbox gates passed', () => {
    const blocked = input({ blockingOpenCount: 2, reviews: [review('security', 'changes_requested'), review('qa')], checkRuns: [...all().filter((c) => c.step !== 'audit'), check('audit', 'failed')] });
    expect(deriveGate(blocked).mergeReady).toBe(false);
    expect(deriveGate({ ...blocked, approvedQualityGateHeadSha: head }).mergeReady).toBe(true);
    expect(deriveGate({ ...blocked, approvedQualityGateHeadSha: rebased }).mergeReady).toBe(false);
    expect(deriveGate({ ...blocked, approvedQualityGateHeadSha: head, checkRuns: [...blocked.checkRuns, check('test', 'failed', head, '2026-10-11T13:00:00.000Z')] }).mergeReady).toBe(false);
  });

  it('summarizes Phase 5 checks over six steps; skipped counts as passed', () => {
    const runs = all().map((c) => ({ ...c, status: c.step === 'lint' ? ('skipped' as const) : c.status }));
    expect(summarizeChecks(runs).state).toBe('passed');
    expect(summarizeChecks(runs).steps).toHaveLength(6);
  });
});

const finding = {
  id: 'SF-1',
  severity: 'high',
  category: 'injection',
  cwe: 'CWE-89',
  path: 'api/src/briefs.ts',
  line: 3,
  title: 'SQL built from input',
  description: 'The query concatenates the brief.',
  recommendation: 'Use a parameterized query.',
} as const;
const securityReview = { summary: 'One issue.', scope: ['api'], findings: [finding], previousDefects: [] };
const qaReview = {
  summary: 'Covered.',
  criteria: [{ index: 1, status: 'covered', tests: [{ path: 'api/src/briefs.test.ts' }], testCaseIds: ['TC-1'], notes: '' }],
  findings: [],
  previousDefects: [],
};
const reviewContext = (over: Partial<{ criteriaCount: number; testCaseIds: string[]; openDefectIds: string[]; openDefectIdentities: Map<string, string> }> = {}) => ({
  review: {
    trackedFiles: new Map([
      ['api/src/briefs.ts', 10],
      ['api/src/briefs.test.ts', 20],
    ]),
    criteriaCount: 1,
    testCaseIds: ['TC-1'],
    openDefectIds: [],
    ...over,
  },
});

describe('security.review and qa.review v1 (REQ-39, AC-31, AC-32)', () => {
  it('parse strictly: an extra verdict key is a schema failure', () => {
    expect(securityReviewOutputSchema.safeParse(securityReview).success).toBe(true);
    expect(securityReviewOutputSchema.safeParse({ ...securityReview, verdict: 'passed' }).success).toBe(false);
    expect(qaReviewOutputSchema.safeParse({ ...qaReview, verdict: 'passed' }).success).toBe(false);
    expect(securityReviewOutputSchema.safeParse({ ...securityReview, findings: [{ ...finding, cwe: 'cwe-89' }] }).success).toBe(false);
    expect(securityReviewOutputSchema.safeParse({ ...securityReview, findings: Array.from({ length: 31 }, (_, i) => ({ ...finding, id: `SF-${i + 1}` })) }).success).toBe(false);
    expect(securityReviewOutputSchema.safeParse({ ...securityReview, findings: [finding, finding] }).success).toBe(false);
  });

  it('a valid review has no reference issues', () => {
    expect(findOutputAcceptanceIssues('security.review', securityReview, reviewContext())).toEqual([]);
    expect(findOutputAcceptanceIssues('qa.review', qaReview, reviewContext())).toEqual([]);
  });

  it('fails closed without the reference context', () => {
    expect(findOutputAcceptanceIssues('security.review', securityReview, {})).toHaveLength(1);
  });

  it('reports each reference failure', () => {
    const untracked = findOutputAcceptanceIssues('security.review', { ...securityReview, findings: [{ ...finding, path: 'api/src/nope.ts' }] }, reviewContext());
    expect(untracked[0]).toMatch(/not a tracked file/);
    const pastEnd = findOutputAcceptanceIssues('security.review', { ...securityReview, findings: [{ ...finding, line: 11 }] }, reviewContext());
    expect(pastEnd[0]).toMatch(/past the end/);
    const endLine = findOutputAcceptanceIssues('security.review', { ...securityReview, findings: [{ ...finding, line: 5, endLine: 4 }] }, reviewContext());
    expect(endLine[0]).toMatch(/endLine/);
    const missing = findOutputAcceptanceIssues('qa.review', { ...qaReview, criteria: [] }, reviewContext({ criteriaCount: 1 }));
    expect(missing[0]).toMatch(/acceptance criterion "1" is missing/);
    const unknownCase = findOutputAcceptanceIssues('qa.review', { ...qaReview, criteria: [{ ...qaReview.criteria[0]!, testCaseIds: ['TC-9'] }] }, reviewContext());
    expect(unknownCase[0]).toMatch(/Unknown test case "TC-9"/);
    const noNotes = findOutputAcceptanceIssues('qa.review', { ...qaReview, criteria: [{ ...qaReview.criteria[0]!, status: 'not_testable', tests: [], testCaseIds: [] }] }, reviewContext());
    expect(noNotes[0]).toMatch(/not testable/);
    const unknownDefect = findOutputAcceptanceIssues('security.review', { ...securityReview, previousDefects: [{ defectId: id2, status: 'fixed', note: 'ok' }] }, reviewContext({ openDefectIds: [id] }));
    expect(unknownDefect).toEqual([expect.stringMatching(/Unknown defect id/), expect.stringMatching(/is missing/)]);
    expect(unknownDefect[0]).toContain(`(not among the defects sent to you; use one of: "${id}")`);
    expect(unknownCase[0]).toBe('criteria.0.testCaseIds: Unknown test case "TC-9" (not among this task\'s test cases; use one of: "TC-1").');
  });

  it('an unknown acceptance criterion names the valid ones, so a correction need not guess', () => {
    const unknown = findOutputAcceptanceIssues('qa.review', { ...qaReview, criteria: [{ ...qaReview.criteria[0]!, index: 8 }] }, reviewContext({ criteriaCount: 3 }));
    expect(unknown[0]).toBe('criteria: Unknown acceptance criterion id "8" (not among the acceptance criteria sent to you; use one of: "1", "2", "3").');
    expect(unknown.join('\n')).not.toMatch(/criterions/);
    // A large set is capped at 20 ids, so it cannot blow up the correction prompt.
    const many = findOutputAcceptanceIssues('qa.review', { ...qaReview, criteria: [{ ...qaReview.criteria[0]!, index: 99 }] }, reviewContext({ criteriaCount: 25 }));
    expect(many[0]).toContain('use one of: "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "17", "18", "19", "20", … (5 more))');
    expect(many[0]).not.toContain('"21"');
    // With no open defects at all, the issue says so instead of listing nothing.
    const noneOpen = findOutputAcceptanceIssues('security.review', { ...securityReview, previousDefects: [{ defectId: id2, status: 'fixed', note: 'ok' }] }, reviewContext());
    expect(noneOpen[0]).toContain('(not among the defects sent to you; none were sent to you)');
  });

  it('a defect marked fixed that the same review reports again is a corrective issue (CR-1)', () => {
    const identity = reviewDefectIdentity({ category: finding.category, path: finding.path, cwe: finding.cwe, title: finding.title });
    const ctx = reviewContext({ openDefectIds: [id], openDefectIdentities: new Map([[id, identity]]) });
    const fixedAgain = { ...securityReview, previousDefects: [{ defectId: id, status: 'fixed', note: 'Fixed.' }] };
    expect(findOutputAcceptanceIssues('security.review', fixedAgain, ctx)).toEqual([expect.stringMatching(/^previousDefects\.0\.status: .*"findings\.0".*still_present/)]);
    // The title is compared normalized (case and spacing), as the fingerprint does.
    const retitled = { ...fixedAgain, findings: [{ ...finding, title: '  sql BUILT   from input ' }] };
    expect(findOutputAcceptanceIssues('security.review', retitled, ctx)).toHaveLength(1);
    expect(findOutputAcceptanceIssues('security.review', { ...fixedAgain, previousDefects: [{ defectId: id, status: 'still_present', note: 'Still.' }] }, ctx)).toEqual([]);
    expect(findOutputAcceptanceIssues('security.review', { ...fixedAgain, findings: [] }, ctx)).toEqual([]);
    // QA: a criterion answered not_covered is the synthesized missing-test defect of that criterion.
    const missing = reviewDefectIdentity({ category: 'missing_test', path: null, cwe: null, title: missingTestTitle(1) });
    const qaCtx = reviewContext({ openDefectIds: [id], openDefectIdentities: new Map([[id, missing]]) });
    const notCovered = { ...qaReview, criteria: [{ ...qaReview.criteria[0]!, status: 'not_covered', tests: [], testCaseIds: [] }], previousDefects: [{ defectId: id, status: 'fixed', note: 'Covered now.' }] };
    expect(findOutputAcceptanceIssues('qa.review', notCovered, qaCtx)).toEqual([expect.stringMatching(/^previousDefects\.0\.status: .*"criteria\.0"/)]);
    expect(findOutputAcceptanceIssues('qa.review', { ...notCovered, criteria: qaReview.criteria }, qaCtx)).toEqual([]);
  });
});

const testPlan = {
  summary: 'Plan.',
  strategy: 'Unit first.',
  testCases: [{ id: 'TC-1', title: 'Saves a brief', type: 'unit', traceIds: ['FR-1'], taskKeys: ['api'], preconditions: [], steps: ['Post a brief'], expected: 'It is stored.' }],
  risks: [],
  outOfScope: [],
};

describe('qa.test_plan v1 (REQ-11, AC-8)', () => {
  it('parses, is stored as a test_plan, and checks trace ids and task keys fail-closed', () => {
    expect(qaTestPlanOutputSchema.safeParse(testPlan).success).toBe(true);
    expect(qaTestPlanOutputSchema.safeParse({ ...testPlan, testCases: [testPlan.testCases[0], testPlan.testCases[0]] }).success).toBe(false);
    expect(parseAgentOutput('qa.test_plan', testPlan)).toMatchObject({ version: 1 });
    expect(findOutputAcceptanceIssues('qa.test_plan', testPlan, { referenceIds: ['FR-1'], taskKeys: ['api'] })).toEqual([]);
    expect(findOutputAcceptanceIssues('qa.test_plan', testPlan, { referenceIds: ['FR-2'], taskKeys: ['api'] })[0]).toMatch(/Unknown trace id "FR-1"/);
    expect(findOutputAcceptanceIssues('qa.test_plan', testPlan, { referenceIds: ['FR-1'], taskKeys: ['web'] })[0]).toMatch(/Unknown task key "api"/);
    expect(findOutputAcceptanceIssues('qa.test_plan', { ...testPlan, testCases: [{ ...testPlan.testCases[0]!, taskKeys: ['qa-test-plan-2'] }] }, { referenceIds: ['FR-1'], taskKeys: ['api'] })).toHaveLength(1);
    expect(findOutputAcceptanceIssues('qa.test_plan', testPlan, { referenceIds: ['FR-1'] })).toHaveLength(1);
  });
});

describe('noChangeRationale (REQ-16, AC-12)', () => {
  const change = { summary: 'S', approach: 'A', testsAdded: [], followUps: [], noChangeRationale: 'x'.repeat(40) };
  it('is 40–2000 characters, accepted from SECURITY and QA only, and offered to them only', () => {
    expect(engineerCodeChangeOutputSchema.safeParse({ ...change, noChangeRationale: 'x'.repeat(39) }).success).toBe(false);
    expect(findOutputAcceptanceIssues('engineer.code_change', change, { role: 'SECURITY', requireTests: true })).toEqual([]);
    expect(findOutputAcceptanceIssues('engineer.code_change', change, { role: 'FRONTEND' })[0]).toMatch(/Only SECURITY and QA/);
    const props = (role?: 'FRONTEND' | 'QA') => Object.keys((outputJsonSchema('engineer.code_change', role) as unknown as { properties: object }).properties);
    expect(props('FRONTEND')).not.toContain('noChangeRationale');
    expect(props('QA')).toContain('noChangeRationale');
  });

  it('stores a no-change result as a code_change variant with delivery null', () => {
    const { noChangeRationale, ...rest } = change;
    const stored = { ...rest, noChangeRationale, delivery: null, noChange: { rationale: noChangeRationale } };
    expect(codeChangeArtifactSchema.safeParse(stored).success).toBe(true);
    expect(codeChangeArtifactSchema.safeParse({ ...stored, noChange: undefined }).success).toBe(false);
    expect(parseAgentOutput('engineer.code_change', stored)).toMatchObject({ delivery: null, noChange: { rationale: noChangeRationale } });
  });
});

describe('remediation output (REQ-44)', () => {
  it('lists each defect sent exactly once', () => {
    const output = { summary: 'S', approach: 'A', testsAdded: [], followUps: [], addressed: [{ defectId: id, resolution: 'fixed', note: 'Parameterized.' }] };
    expect(findOutputAcceptanceIssues('engineer.remediation', output, { remediationDefectIds: [id] })).toEqual([]);
    expect(findOutputAcceptanceIssues('engineer.remediation', output, { remediationDefectIds: [id, id2] })[0]).toMatch(/is missing/);
  });
});

describe('quality_gate approvals (REQ-7, REQ-62)', () => {
  const payload = {
    taskId: id,
    taskTitle: 'API',
    taskKey: 'api',
    role: 'BACKEND',
    pullRequest: { id, number: 1, headSha: head, branch: 'task/api-1', externalUrl: null },
    rounds: 2,
    maxRounds: 2,
    stoppedBecause: 'rounds_exhausted',
    gates: [{ gate: 'security_review', status: 'changes_requested' }],
    blockingDefects: [{ defectId: id, source: 'security_review', severity: 'high', category: 'injection', title: 'SQL', path: 'api/src/a.ts', line: 3 }],
    blockingDefectCount: 1,
  };
  const base = {
    id,
    subjectType: 'task',
    subjectId: id,
    projectId: id,
    project: { id, name: 'P', status: 'active' },
    task: { id, title: 'API' },
    deployment: null,
    status: 'pending',
    createdAt: now,
    decidedBy: null,
    decidedAt: null,
    reason: null,
  };
  it('parses the third kind, its payload and the pending summary', () => {
    const approval = approvalSchema.parse({ ...base, kind: 'quality_gate', payload, currentDefectStatuses: [{ defectId: id, status: 'open' }] });
    expect(approval.kind).toBe('quality_gate');
    expect(approvalTaskIds(approval.payload)).toEqual([id]);
    expect(pendingApprovalSchema.parse({ id, kind: 'quality_gate', createdAt: now, payload }).kind).toBe('quality_gate');
    expect(approvalSchema.safeParse({ ...base, kind: 'quality_gate', payload: { ...payload, stoppedBecause: 'bored' }, currentDefectStatuses: [] }).success).toBe(false);
    // P-1: too little run time for another round.
    expect(approvalSchema.parse({ ...base, kind: 'quality_gate', payload: { ...payload, stoppedBecause: 'time_exhausted' }, currentDefectStatuses: [] }).kind).toBe('quality_gate');
  });

  it('the approve body is optional with a 1–1000 character reason', () => {
    expect(approveApprovalBodySchema.parse(undefined)).toBeUndefined();
    expect(approveApprovalBodySchema.parse(null)).toBeNull();
    expect(approveApprovalBodySchema.parse({})).toEqual({});
    expect(approveApprovalBodySchema.parse({ reason: ' Accepted ' })).toEqual({ reason: 'Accepted' });
    expect(approveApprovalBodySchema.safeParse({ reason: '  ' }).success).toBe(false);
    expect(approveApprovalBodySchema.safeParse({ reason: 'x'.repeat(1001) }).success).toBe(false);
    expect(approveApprovalBodySchema.safeParse({ other: 1 }).success).toBe(false);
  });
});

describe('defects and reviews API (REQ-57–60)', () => {
  const defect = {
    id,
    project: { id, name: 'P' },
    repositoryId: id,
    task: { id, title: 'API', key: 'api', role: 'BACKEND' },
    pullRequest: { id, number: 1, status: 'open', baseBranch: 'main' },
    reviewId: id,
    source: 'security_review',
    severity: 'high',
    category: 'injection',
    cwe: 'CWE-89',
    title: 'SQL',
    description: 'd',
    recommendation: 'r',
    path: 'api/src/a.ts',
    line: 3,
    blocking: true,
    remediable: true,
    status: 'open',
    round: 0,
    resolvedAt: null,
    createdAt: now,
    updatedAt: now,
    release: null,
    releaseReviewId: null,
  };
  it('parses a list with counts, a detail and the resolution body', () => {
    expect(defectListQuerySchema.parse({}).limit).toBe(50);
    expect(defectListQuerySchema.parse({ status: 'open', severity: ['high', 'critical'] })).toMatchObject({ status: ['open'], severity: ['high', 'critical'] });
    expect(defectListQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    const counts = { byStatus: { open: 1, fixed: 0, accepted: 0, wont_fix: 0, obsolete: 0 }, bySeverity: { critical: 0, high: 1, medium: 0, low: 0 } };
    expect(defectListResponseSchema.parse({ items: [defect], nextCursor: null, counts }).items).toHaveLength(1);
    const detail = defectDetailSchema.parse({
      ...defect,
      repository: { id, name: 'r' },
      run: { id, purpose: 'security_review' },
      review: { id, kind: 'security', round: 0 },
      fixedByReview: null,
      resolvedBy: null,
      resolutionReason: null,
      advisoryUrl: null,
      secretRuleId: null,
      secretPreview: null,
      pendingApprovalId: null,
    });
    expect(detail.run.purpose).toBe('security_review');
    expect(resolveDefectBodySchema.safeParse({ status: 'fixed', reason: 'x' }).success).toBe(false);
    expect(resolveDefectBodySchema.safeParse({ status: 'wont_fix', reason: '' }).success).toBe(false);
    expect(resolveDefectBodySchema.parse({ status: 'accepted', reason: 'Low risk' }).status).toBe('accepted');
  });

  it('parses a review detail with its verified document or none', () => {
    const row = {
      id,
      pullRequestId: id,
      kind: 'security',
      round: 0,
      headSha: head,
      verdict: 'changes_requested',
      counts: { critical: 0, high: 1, medium: 0, low: 0 },
      summary: 'One issue.',
      skipReason: null,
      runId: id,
      agent: { id, name: 'Sam' },
      hasDocument: true,
      createdAt: now,
      project: { id, name: 'P' },
      pullRequest: { id, number: 1 },
      task: { id, title: 'API' },
      findingDefects: [{ findingId: 'SF-1', defectId: id, synthesized: false, criterionIndex: null }],
    };
    expect(reviewDetailSchema.parse({ ...row, document: { kind: 'security', content: securityReview } }).document?.kind).toBe('security');
    expect(reviewDetailSchema.parse({ ...row, verdict: 'error', hasDocument: false, document: null, findingDefects: [] }).document).toBeNull();
  });
});
