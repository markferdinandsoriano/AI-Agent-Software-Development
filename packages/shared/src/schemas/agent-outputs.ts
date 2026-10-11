import { z } from 'zod';
import { AGENT_ROLES, type AgentRole } from '../agents.ts';
import {
  type ArtifactKind,
  GATE_STATUSES,
  isTestPath,
  PLANNING_ROLES,
  QUALITY_GATES,
  ROLE_ARTIFACT_KINDS,
  SEVERITIES,
} from '../orchestration.ts';
import { hasNoNullCharacters, NULL_CHARACTER_MESSAGE } from './common.ts';
import { diffStatsSchema } from './diff-stats.ts';

/**
 * Structured outputs agents must return. Each schema converts to JSON Schema (passed to the model transport)
 * and is re-validated with Zod before the orchestrator accepts a result. Size caps live in maxLength/maxItems;
 * refinements (graph checks, NUL) are enforced by Zod only, since JSON Schema cannot express them.
 */

/** PostgreSQL jsonb cannot store U+0000, so outputs containing it are rejected like any other invalid output. */
function text(max: number) {
  return z.string().min(1).max(max).refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE });
}

export const DELEGABLE_ROLES = AGENT_ROLES.filter((role) => role !== 'CEO') as [
  Exclude<(typeof AGENT_ROLES)[number], 'CEO'>,
  ...Exclude<(typeof AGENT_ROLES)[number], 'CEO'>[],
];

export const DELEGATION_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const delegationKeySchema = z.string().regex(DELEGATION_KEY_PATTERN);

export const MAX_DELEGATIONS = 10;

const delegationSchema = z.strictObject({
  key: delegationKeySchema,
  role: z.enum(DELEGABLE_ROLES),
  title: text(200),
  objective: text(4000),
  acceptanceCriteria: z.array(text(2000)).min(1).max(20),
  dependsOn: z.array(delegationKeySchema).max(MAX_DELEGATIONS),
});
export type Delegation = z.infer<typeof delegationSchema>;

/**
 * Duplicate keys, duplicate, unknown or self dependencies, and cycles. Returns human-readable issues (empty when
 * valid). `noun` names the items in messages (CEO delegations, Eng Lead engineering tasks).
 */
export function findDelegationGraphIssues(
  delegations: readonly Pick<Delegation, 'key' | 'dependsOn'>[],
  noun: { singular: string; plural: string } = { singular: 'Delegation', plural: 'Delegation' },
): string[] {
  const issues: string[] = [];
  const keys = new Set<string>();
  const lower = noun.singular.toLowerCase();
  for (const d of delegations) {
    if (keys.has(d.key)) issues.push(`Duplicate ${lower} key "${d.key}".`);
    keys.add(d.key);
  }
  for (const d of delegations) {
    const seen = new Set<string>();
    for (const dep of d.dependsOn) {
      if (seen.has(dep)) {
        issues.push(`Duplicate dependency "${dep}" in "${d.key}".`);
        continue;
      }
      seen.add(dep);
      if (dep === d.key) issues.push(`${noun.singular} "${d.key}" depends on itself.`);
      else if (!keys.has(dep)) issues.push(`${noun.singular} "${d.key}" depends on unknown key "${dep}".`);
    }
  }
  if (issues.length > 0) return issues;

  const edges = new Map(delegations.map((d) => [d.key, d.dependsOn]));
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (key: string): boolean => {
    if (state.get(key) === 'done') return false;
    if (state.get(key) === 'visiting') return true;
    state.set(key, 'visiting');
    for (const dep of edges.get(key) ?? []) if (visit(dep)) return true;
    state.set(key, 'done');
    return false;
  };
  for (const d of delegations) {
    if (visit(d.key)) {
      issues.push(`${noun.plural} dependencies form a cycle through "${d.key}".`);
      break;
    }
  }
  return issues;
}

export const ceoDelegationOutputSchema = z
  .strictObject({
    summary: text(4000),
    delegations: z.array(delegationSchema).max(MAX_DELEGATIONS),
  })
  .superRefine((value, ctx) => {
    for (const message of findDelegationGraphIssues(value.delegations)) {
      ctx.addIssue({ code: 'custom', message, path: ['delegations'] });
    }
  });
export type CeoDelegationOutput = z.infer<typeof ceoDelegationOutputSchema>;

export const REQUIREMENT_PRIORITIES = ['must', 'should', 'could', 'wont'] as const;
export type RequirementPriority = (typeof REQUIREMENT_PRIORITIES)[number];

/** Relative size of a story or engineering task (A-12). */
export const ESTIMATES = ['xs', 's', 'm', 'l', 'xl'] as const;
export type Estimate = (typeof ESTIMATES)[number];

/**
 * Stable ids (REQ-1, REQ-2): user stories `US-n`, functional `FR-n`, non-functional `NFR-n`, epics `EP-n`,
 * stories `ST-n`. Downstream agents cite them; the orchestrator checks every citation against the input artifacts.
 */
export const STABLE_ID_PATTERNS = {
  userStory: /^US-[1-9][0-9]{0,3}$/,
  functional: /^FR-[1-9][0-9]{0,3}$/,
  nonFunctional: /^NFR-[1-9][0-9]{0,3}$/,
  epic: /^EP-[1-9][0-9]{0,3}$/,
  story: /^ST-[1-9][0-9]{0,3}$/,
  /** Design spec screens (Phase 4). */
  screen: /^SC-[1-9][0-9]{0,3}$/,
  /** What a backlog story or epic may cite: a requirement id. */
  requirementRef: /^(US|FR|NFR)-[1-9][0-9]{0,3}$/,
  /** What an engineering task may trace to: a requirement or story id. */
  traceRef: /^(US|FR|NFR|ST)-[1-9][0-9]{0,3}$/,
} as const;

const idSchema = (pattern: RegExp) => z.string().regex(pattern);

/** Adds a "Duplicate id" issue for every id seen twice in `ids` (each with its path). */
function reportDuplicateIds(ctx: z.RefinementCtx, ids: readonly { id: string; path: (string | number)[] }[]): void {
  const seen = new Set<string>();
  for (const { id, path } of ids) {
    if (seen.has(id)) ctx.addIssue({ code: 'custom', message: `Duplicate id "${id}".`, path });
    seen.add(id);
  }
}

const userStoryV1Schema = z.strictObject({
  asA: text(2000),
  iWant: text(2000),
  soThat: text(2000),
  acceptanceCriteria: z.array(text(2000)).min(1).max(10),
});

/** Phase 2 (v1) requirements: stories without ids, free-form FR ids, NFRs as strings. Read-only (A-1). */
export const businessAnalystRequirementsV1OutputSchema = z.strictObject({
  summary: text(4000),
  userStories: z.array(userStoryV1Schema).max(30),
  functionalRequirements: z
    .array(z.strictObject({ id: text(40), statement: text(2000), priority: z.enum(REQUIREMENT_PRIORITIES) }))
    .max(50),
  nonFunctionalRequirements: z.array(text(2000)).max(30),
  assumptions: z.array(text(2000)).max(20),
  openQuestions: z.array(text(2000)).max(20),
});
export type BusinessAnalystRequirementsV1Output = z.infer<typeof businessAnalystRequirementsV1OutputSchema>;

/** Requirements v2 (REQ-1): v1 plus stable, unique ids. What the Business Analyst returns from Phase 3 on. */
export const businessAnalystRequirementsOutputSchema = z
  .strictObject({
    summary: text(4000),
    userStories: z.array(userStoryV1Schema.extend({ id: idSchema(STABLE_ID_PATTERNS.userStory) })).max(30),
    functionalRequirements: z
      .array(
        z.strictObject({
          id: idSchema(STABLE_ID_PATTERNS.functional),
          statement: text(2000),
          priority: z.enum(REQUIREMENT_PRIORITIES),
        }),
      )
      .max(50),
    nonFunctionalRequirements: z
      .array(z.strictObject({ id: idSchema(STABLE_ID_PATTERNS.nonFunctional), statement: text(2000) }))
      .max(30),
    assumptions: z.array(text(2000)).max(20),
    openQuestions: z.array(text(2000)).max(20),
  })
  .superRefine((value, ctx) => {
    reportDuplicateIds(ctx, [
      ...value.userStories.map((s, i) => ({ id: s.id, path: ['userStories', i, 'id'] })),
      ...value.functionalRequirements.map((r, i) => ({ id: r.id, path: ['functionalRequirements', i, 'id'] })),
      ...value.nonFunctionalRequirements.map((r, i) => ({ id: r.id, path: ['nonFunctionalRequirements', i, 'id'] })),
    ]);
  });
export type BusinessAnalystRequirementsOutput = z.infer<typeof businessAnalystRequirementsOutputSchema>;

export const MAX_BACKLOG_STORIES = 150;

const backlogStorySchema = z.strictObject({
  id: idSchema(STABLE_ID_PATTERNS.story),
  title: text(200),
  asA: text(2000),
  iWant: text(2000),
  soThat: text(2000),
  acceptanceCriteria: z.array(text(2000)).min(1).max(10),
  priority: z.enum(REQUIREMENT_PRIORITIES),
  estimate: z.enum(ESTIMATES),
  requirementIds: z.array(idSchema(STABLE_ID_PATTERNS.requirementRef)).min(1).max(20),
});

/** The Product Manager's prioritized backlog (REQ-2, A-4). */
export const productManagerBacklogOutputSchema = z
  .strictObject({
    summary: text(4000),
    epics: z
      .array(
        z.strictObject({
          id: idSchema(STABLE_ID_PATTERNS.epic),
          title: text(200),
          goal: text(2000),
          requirementIds: z.array(idSchema(STABLE_ID_PATTERNS.requirementRef)).max(50),
          stories: z.array(backlogStorySchema).min(1).max(30),
        }),
      )
      .max(20),
    releasePlan: z
      .array(z.strictObject({ name: text(200), storyIds: z.array(idSchema(STABLE_ID_PATTERNS.story)).min(1).max(MAX_BACKLOG_STORIES) }))
      .max(10),
    risks: z.array(text(2000)).max(20),
    assumptions: z.array(text(2000)).max(20),
    openQuestions: z.array(text(2000)).max(20),
  })
  .superRefine((value, ctx) => {
    const stories = value.epics.flatMap((epic, e) => epic.stories.map((story, s) => ({ story, path: ['epics', e, 'stories', s, 'id'] })));
    if (stories.length > MAX_BACKLOG_STORIES) {
      ctx.addIssue({ code: 'custom', message: `A backlog has at most ${MAX_BACKLOG_STORIES} stories (found ${stories.length}).`, path: ['epics'] });
    }
    reportDuplicateIds(ctx, [
      ...value.epics.map((epic, e) => ({ id: epic.id, path: ['epics', e, 'id'] })),
      ...stories.map(({ story, path }) => ({ id: story.id, path })),
    ]);
    const storyIds = new Set(stories.map(({ story }) => story.id));
    value.releasePlan.forEach((release, r) => {
      for (const id of release.storyIds) {
        if (!storyIds.has(id)) ctx.addIssue({ code: 'custom', message: `Release "${release.name}" lists unknown story "${id}".`, path: ['releasePlan', r, 'storyIds'] });
      }
    });
  });
export type ProductManagerBacklogOutput = z.infer<typeof productManagerBacklogOutputSchema>;

/** Roles an Eng Lead engineering task may target; they run in Phase 4 (UI/UX, frontend, backend) or 5. */
export const ENGINEERING_TASK_ROLES = ['UI_UX', 'FRONTEND', 'BACKEND', 'SECURITY', 'QA'] as const;
export const MAX_ENGINEERING_TASKS = 40;

const engineeringTaskSchema = z.strictObject({
  key: delegationKeySchema,
  role: z.enum(ENGINEERING_TASK_ROLES),
  title: text(200),
  objective: text(4000),
  acceptanceCriteria: z.array(text(2000)).min(1).max(10),
  traceIds: z.array(idSchema(STABLE_ID_PATTERNS.traceRef)).min(1).max(20),
  estimate: z.enum(ESTIMATES),
  dependsOn: z.array(delegationKeySchema).max(MAX_ENGINEERING_TASKS),
});
export type EngineeringTask = z.infer<typeof engineeringTaskSchema>;

/** The Engineering Lead's technical plan with the engineering tasks Phase 4 will execute (REQ-3, A-4). */
export const engineeringLeadTechnicalPlanOutputSchema = z
  .strictObject({
    summary: text(4000),
    architecture: z.strictObject({
      overview: text(8000),
      components: z.array(z.strictObject({ name: text(200), responsibility: text(2000), technology: text(200) })).max(30),
      dataModel: z
        .array(
          z.strictObject({
            entity: text(200),
            fields: z.array(text(200)).max(40),
            notes: z.string().max(2000).refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE }),
          }),
        )
        .max(40),
      integrations: z.array(text(2000)).max(20),
    }),
    decisions: z
      .array(z.strictObject({ title: text(200), choice: text(2000), rationale: text(4000), alternatives: z.array(text(2000)).max(10) }))
      .max(30),
    nonFunctional: z.array(z.strictObject({ concern: text(200), approach: text(2000) })).max(30),
    engineeringTasks: z.array(engineeringTaskSchema).max(MAX_ENGINEERING_TASKS),
    risks: z.array(text(2000)).max(20),
    openQuestions: z.array(text(2000)).max(20),
  })
  .superRefine((value, ctx) => {
    for (const message of findDelegationGraphIssues(value.engineeringTasks, { singular: 'Engineering task', plural: 'Engineering task' })) {
      ctx.addIssue({ code: 'custom', message, path: ['engineeringTasks'] });
    }
  });
export type EngineeringLeadTechnicalPlanOutput = z.infer<typeof engineeringLeadTechnicalPlanOutputSchema>;

/** The UI/UX agent's design specification (Phase 4, `ui_ux.design_spec` v1). */
export const uiUxDesignSpecOutputSchema = z
  .strictObject({
    summary: text(4000),
    principles: z.array(text(2000)).max(20),
    screens: z
      .array(
        z.strictObject({
          id: idSchema(STABLE_ID_PATTERNS.screen),
          name: text(200),
          purpose: text(2000),
          layout: text(4000),
          components: z.array(text(200)).max(40),
          states: z.array(text(2000)).max(20),
          /** Backlog stories this screen serves; each must exist in the backlog input (acceptance check, REQ-6). */
          storyIds: z.array(idSchema(STABLE_ID_PATTERNS.story)).max(20),
        }),
      )
      .min(1)
      .max(40),
    components: z.array(z.strictObject({ name: text(200), purpose: text(2000), variants: z.array(text(200)).max(20) })).max(60),
    accessibility: z.array(text(2000)).max(30),
    openQuestions: z.array(text(2000)).max(20),
  })
  .superRefine((value, ctx) => {
    reportDuplicateIds(
      ctx,
      value.screens.map((screen, i) => ({ id: screen.id, path: ['screens', i, 'id'] })),
    );
  });
export type UiUxDesignSpecOutput = z.infer<typeof uiUxDesignSpecOutputSchema>;

/** A repository-relative path an agent names (tests it added): forward slashes, no leading slash, no `..`. */
const repoPathSchema = text(500).refine(
  (value) => !value.startsWith('/') && !value.includes('\\') && value.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
  { message: 'Must be a repository-relative path (no leading slash, no "." or ".." segments)' },
);

/** `noChangeRationale` length bounds (ADR 0014): a reason of at least 40 characters. */
export const NO_CHANGE_RATIONALE_MIN_LENGTH = 40;
export const NO_CHANGE_RATIONALE_MAX_LENGTH = 2000;

/** Roles that may answer a coding task with a recorded reason instead of a change (ADR 0014, A-22). */
export const NO_CHANGE_ROLES: readonly AgentRole[] = ['SECURITY', 'QA'];

const codeChangeFields = {
  summary: text(4000),
  approach: text(4000),
  testsAdded: z.array(repoPathSchema).max(60),
  followUps: z.array(text(2000)).max(20),
};

/**
 * What a coding agent returns after editing its workspace (`engineer.code_change` v1). The files changed are taken from
 * the workspace diff by the orchestrator, never from this claim; every `testsAdded` path must be among them.
 * `noChangeRationale` (Phase 5, ADR 0014): SECURITY and QA only (the JSON Schema sent to other roles omits it, and an
 * acceptance check rejects it for them); with it and an empty diff the task succeeds with no pull request.
 */
export const engineerCodeChangeOutputSchema = z.strictObject({
  ...codeChangeFields,
  noChangeRationale: z
    .string()
    .min(NO_CHANGE_RATIONALE_MIN_LENGTH)
    .max(NO_CHANGE_RATIONALE_MAX_LENGTH)
    .refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE })
    .optional(),
});
export type EngineerCodeChangeOutput = z.infer<typeof engineerCodeChangeOutputSchema>;

/** The schema sent to FRONTEND and BACKEND (and used for their JSON Schema): no `noChangeRationale` (A-22). */
const engineerCodeChangeWithoutRationaleSchema = z.strictObject(codeChangeFields);

/**
 * A remediation round's output (Phase 5, `engineer.remediation` v1): the code change fields plus one `addressed` entry
 * per open defect sent, `fixed` (changed) or `disputed` (the note says why; the next review decides).
 */
export const engineerRemediationOutputSchema = z.strictObject({
  ...codeChangeFields,
  addressed: z
    .array(z.strictObject({ defectId: z.uuid(), resolution: z.enum(['fixed', 'disputed']), note: text(1000) }))
    .min(1)
    .max(100),
});
export type EngineerRemediationOutput = z.infer<typeof engineerRemediationOutputSchema>;

/** Test case ids of a test plan (`TC-n`). */
export const TEST_CASE_ID_PATTERN = /^TC-[1-9][0-9]{0,3}$/;
export const MAX_TEST_CASES = 200;
export const TEST_CASE_TYPES = ['unit', 'integration', 'manual'] as const;

const testCaseSchema = z.strictObject({
  id: z.string().regex(TEST_CASE_ID_PATTERN),
  title: text(200),
  type: z.enum(TEST_CASE_TYPES),
  /** Requirement and story ids (US, FR, NFR, ST) of the input requirements and backlog. */
  traceIds: z.array(z.string().regex(/^(US|FR|NFR|ST)-[1-9][0-9]{0,3}$/)).min(1).max(20),
  /** Keys of the engineering tasks of the input technical plan this case belongs to. */
  taskKeys: z.array(z.string().regex(DELEGATION_KEY_PATTERN)).min(1).max(40),
  preconditions: z.array(text(1000)).max(10),
  steps: z.array(text(1000)).min(1).max(20),
  expected: text(2000),
});
export type TestCase = z.infer<typeof testCaseSchema>;

/** The QA test plan (Phase 5, `qa.test_plan` v1, artifact kind `test_plan`; REQ-11). */
export const qaTestPlanOutputSchema = z
  .strictObject({
    summary: text(4000),
    strategy: text(4000),
    testCases: z.array(testCaseSchema).min(1).max(MAX_TEST_CASES),
    risks: z.array(text(2000)).max(20),
    outOfScope: z.array(text(2000)).max(20),
  })
  .superRefine((value, ctx) => {
    reportDuplicateIds(
      ctx,
      value.testCases.map((c, i) => ({ id: c.id, path: ['testCases', i, 'id'] })),
    );
  });
export type QaTestPlanOutput = z.infer<typeof qaTestPlanOutputSchema>;

/** Security finding categories (ADR 0013). `prompt_injection`: instructions aimed at reviewers inside the change. */
export const SECURITY_FINDING_CATEGORIES = [
  'injection',
  'xss',
  'authentication',
  'authorization',
  'secrets',
  'cryptography',
  'ssrf',
  'path_traversal',
  'deserialization',
  'denial_of_service',
  'logging',
  'configuration',
  'dependency',
  'prompt_injection',
  'other',
] as const;
export const QA_FINDING_CATEGORIES = ['missing_test', 'failing_behaviour', 'weak_assertion', 'flaky_test', 'test_plan_gap', 'regression_risk', 'other'] as const;
export const QA_CRITERION_STATUSES = ['covered', 'partially_covered', 'not_covered', 'not_testable'] as const;
export const MAX_REVIEW_FINDINGS = 30;
/** Review outputs are capped at 64 KB (REQ-39). */
export const MAX_REVIEW_OUTPUT_BYTES = 64 * 1024;
export const CWE_PATTERN = /^CWE-[0-9]{1,5}$/;

const previousDefectsSchema = z
  .array(z.strictObject({ defectId: z.uuid(), status: z.enum(['fixed', 'still_present']), note: text(1000) }))
  .max(240);

/**
 * A security review (Phase 5, `security.review` v1). No verdict field: the orchestrator computes it (REQ-40). Model-
 * authored text: render as text only, never publish to GitHub (A-21).
 */
export const securityReviewOutputSchema = z
  .strictObject({
    summary: text(500),
    scope: z.array(text(500)).max(20),
    findings: z
      .array(
        z.strictObject({
          id: z.string().regex(/^SF-[1-9][0-9]{0,2}$/),
          severity: z.enum(SEVERITIES),
          category: z.enum(SECURITY_FINDING_CATEGORIES),
          cwe: z.string().regex(CWE_PATTERN).optional(),
          path: repoPathSchema,
          line: z.number().int().min(1).optional(),
          endLine: z.number().int().min(1).optional(),
          title: text(200),
          description: text(2000),
          recommendation: text(2000),
        }),
      )
      .max(MAX_REVIEW_FINDINGS),
    previousDefects: previousDefectsSchema,
  })
  .superRefine((value, ctx) => {
    reportDuplicateIds(
      ctx,
      value.findings.map((f, i) => ({ id: f.id, path: ['findings', i, 'id'] })),
    );
  });
export type SecurityReviewOutput = z.infer<typeof securityReviewOutputSchema>;

/** A QA review (Phase 5, `qa.review` v1): coverage of every acceptance criterion (1-based, A-18), findings, defects. */
export const qaReviewOutputSchema = z
  .strictObject({
    summary: text(500),
    criteria: z
      .array(
        z.strictObject({
          index: z.number().int().min(1).max(100),
          status: z.enum(QA_CRITERION_STATUSES),
          tests: z.array(z.strictObject({ path: repoPathSchema, name: text(200).optional() })).max(20),
          testCaseIds: z.array(z.string().regex(TEST_CASE_ID_PATTERN)).max(50),
          notes: z.string().max(2000).refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE }),
        }),
      )
      .max(20),
    findings: z
      .array(
        z.strictObject({
          id: z.string().regex(/^QF-[1-9][0-9]{0,2}$/),
          severity: z.enum(SEVERITIES),
          category: z.enum(QA_FINDING_CATEGORIES),
          path: repoPathSchema.optional(),
          line: z.number().int().min(1).optional(),
          title: text(200),
          description: text(2000),
          recommendation: text(2000),
        }),
      )
      .max(MAX_REVIEW_FINDINGS),
    previousDefects: previousDefectsSchema,
  })
  .superRefine((value, ctx) => {
    reportDuplicateIds(
      ctx,
      value.findings.map((f, i) => ({ id: f.id, path: ['findings', i, 'id'] })),
    );
  });
export type QaReviewOutput = z.infer<typeof qaReviewOutputSchema>;

// ---- Phase 6 release reviews (ADR 0016): no verdict field; the orchestrator decides. ----

/** Security release review categories: the Phase 5 ones plus `release_configuration` (environment, headers, health). */
export const RELEASE_SECURITY_FINDING_CATEGORIES = [...SECURITY_FINDING_CATEGORIES, 'release_configuration'] as const;
export const RELEASE_QA_FINDING_CATEGORIES = ['missing_verification', 'failing_behaviour', 'regression_risk', 'smoke_gap', 'other'] as const;
export const RELEASE_CRITERION_STATUSES = ['verified', 'partially_verified', 'not_verified', 'not_testable'] as const;
export const RELEASE_EVIDENCE_KINDS = ['smoke_test', 'unit_test', 'test_case', 'code'] as const;
export const MAX_RELEASE_CRITERIA = 150;
export const MAX_RESIDUAL_RISKS = 10;

/** A release's repository-wide security readiness review (`security.release_review` v1). Model text: render as text. */
export const securityReleaseReviewOutputSchema = z
  .strictObject({
    summary: text(500),
    scope: z.array(text(500)).max(20),
    findings: z
      .array(
        z.strictObject({
          id: z.string().regex(/^RS-[1-9][0-9]{0,2}$/),
          severity: z.enum(SEVERITIES),
          category: z.enum(RELEASE_SECURITY_FINDING_CATEGORIES),
          cwe: z.string().regex(CWE_PATTERN).optional(),
          path: repoPathSchema,
          line: z.number().int().min(1).optional(),
          endLine: z.number().int().min(1).optional(),
          title: text(200),
          description: text(2000),
          recommendation: text(2000),
        }),
      )
      .max(MAX_REVIEW_FINDINGS),
    previousDefects: previousDefectsSchema,
    residualRisks: z.array(text(300)).max(MAX_RESIDUAL_RISKS),
  })
  .superRefine((value, ctx) => {
    reportDuplicateIds(
      ctx,
      value.findings.map((f, i) => ({ id: f.id, path: ['findings', i, 'id'] })),
    );
  });
export type SecurityReleaseReviewOutput = z.infer<typeof securityReleaseReviewOutputSchema>;

/**
 * A release's QA verification (`qa.release_verification` v1): one entry per `must` requirement and story with evidence,
 * and findings. A `must` id left `not_verified` becomes a synthesized `high` `missing_verification` finding (REQ-59).
 */
export const qaReleaseVerificationOutputSchema = z
  .strictObject({
    summary: text(500),
    criteria: z
      .array(
        z.strictObject({
          traceId: z.string().regex(STABLE_ID_PATTERNS.traceRef),
          status: z.enum(RELEASE_CRITERION_STATUSES),
          evidence: z.array(z.strictObject({ kind: z.enum(RELEASE_EVIDENCE_KINDS), ref: text(500) })).max(10),
          notes: z.string().max(2000).refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE }),
        }),
      )
      .max(MAX_RELEASE_CRITERIA),
    findings: z
      .array(
        z.strictObject({
          id: z.string().regex(/^RQ-[1-9][0-9]{0,2}$/),
          severity: z.enum(SEVERITIES),
          category: z.enum(RELEASE_QA_FINDING_CATEGORIES),
          path: repoPathSchema.optional(),
          line: z.number().int().min(1).optional(),
          title: text(200),
          description: text(2000),
          recommendation: text(2000),
        }),
      )
      .max(MAX_REVIEW_FINDINGS),
    previousDefects: previousDefectsSchema,
  })
  .superRefine((value, ctx) => {
    reportDuplicateIds(
      ctx,
      value.findings.map((f, i) => ({ id: f.id, path: ['findings', i, 'id'] })),
    );
  });
export type QaReleaseVerificationOutput = z.infer<typeof qaReleaseVerificationOutputSchema>;

/** The title of the synthesized finding for a `must` id left `not_verified` (REQ-59). */
export function missingVerificationTitle(traceId: string): string {
  return `${traceId} is not verified`;
}

/** What the orchestrator adds to an accepted code change when it stores it as a `code_change` artifact. */
export const codeChangeDeliverySchema = z.strictObject({
  pullRequestNumber: z.number().int().positive(),
  branch: z.string().min(1).max(200),
  mergedSha: z.string().regex(/^[0-9a-f]{40}$/),
  files: diffStatsSchema,
});
export type CodeChangeDelivery = z.infer<typeof codeChangeDeliverySchema>;

/** The quality record of a merged change (Phase 5, REQ-50): rounds, gate statuses, reviews and defect counts. */
export const codeChangeQualitySchema = z.strictObject({
  rounds: z.number().int().min(0),
  gates: z.array(z.strictObject({ gate: z.enum(QUALITY_GATES), status: z.enum(GATE_STATUSES) })).max(QUALITY_GATES.length),
  reviewIds: z.array(z.uuid()).max(16),
  defectCounts: z.strictObject({ open: z.number().int().min(0), fixed: z.number().int().min(0), accepted: z.number().int().min(0) }),
});
export type CodeChangeQuality = z.infer<typeof codeChangeQualitySchema>;

/**
 * The stored `code_change` artifact: the agent's output plus the orchestrator's delivery record (merged pull request),
 * and from Phase 5 its quality record. A SECURITY or QA result with no change (ADR 0014) has `delivery: null` and
 * `noChange: { rationale }` instead (S-5).
 */
export const codeChangeArtifactSchema = engineerCodeChangeOutputSchema
  .extend({
    delivery: codeChangeDeliverySchema.nullable(),
    noChange: z.strictObject({ rationale: text(NO_CHANGE_RATIONALE_MAX_LENGTH) }).optional(),
    quality: codeChangeQualitySchema.optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.delivery === null) !== (value.noChange !== undefined)) {
      ctx.addIssue({ code: 'custom', message: 'A code change has either a delivery record or a no-change rationale.', path: ['delivery'] });
    }
  });
export type CodeChangeArtifact = z.infer<typeof codeChangeArtifactSchema>;

/** Serialized CEO outputs larger than this are rejected (bounds the project detail and approval payloads). */
export const MAX_AGENT_OUTPUT_BYTES = 64 * 1024;
/** Planning documents (requirements, backlog, technical plan) may be larger (REQ-4). */
export const MAX_PLANNING_OUTPUT_BYTES = 256 * 1024;

export const AGENT_OUTPUT_SCHEMAS = {
  'ceo.delegation': { version: 1, schema: ceoDelegationOutputSchema, maxBytes: MAX_AGENT_OUTPUT_BYTES },
  'business_analyst.requirements': { version: 2, schema: businessAnalystRequirementsOutputSchema, maxBytes: MAX_PLANNING_OUTPUT_BYTES },
  'product_manager.backlog': { version: 1, schema: productManagerBacklogOutputSchema, maxBytes: MAX_PLANNING_OUTPUT_BYTES },
  'engineering_lead.technical_plan': { version: 1, schema: engineeringLeadTechnicalPlanOutputSchema, maxBytes: MAX_PLANNING_OUTPUT_BYTES },
  'ui_ux.design_spec': { version: 1, schema: uiUxDesignSpecOutputSchema, maxBytes: MAX_PLANNING_OUTPUT_BYTES },
  'engineer.code_change': { version: 1, schema: engineerCodeChangeOutputSchema, maxBytes: MAX_AGENT_OUTPUT_BYTES },
  /** Phase 5. */
  'qa.test_plan': { version: 1, schema: qaTestPlanOutputSchema, maxBytes: MAX_PLANNING_OUTPUT_BYTES },
  'security.review': { version: 1, schema: securityReviewOutputSchema, maxBytes: MAX_REVIEW_OUTPUT_BYTES },
  'qa.review': { version: 1, schema: qaReviewOutputSchema, maxBytes: MAX_REVIEW_OUTPUT_BYTES },
  'engineer.remediation': { version: 1, schema: engineerRemediationOutputSchema, maxBytes: MAX_AGENT_OUTPUT_BYTES },
  /** Phase 6 (ADR 0016). */
  'security.release_review': { version: 1, schema: securityReleaseReviewOutputSchema, maxBytes: MAX_REVIEW_OUTPUT_BYTES },
  'qa.release_verification': { version: 1, schema: qaReleaseVerificationOutputSchema, maxBytes: MAX_REVIEW_OUTPUT_BYTES },
} as const;
export type AgentOutputSchemaId = keyof typeof AGENT_OUTPUT_SCHEMAS;
export const AGENT_OUTPUT_SCHEMA_IDS = Object.keys(AGENT_OUTPUT_SCHEMAS) as [AgentOutputSchemaId, ...AgentOutputSchemaId[]];

/** The serialized-size cap for a schema's output (REQ-4). */
export function agentOutputMaxBytes(id: AgentOutputSchemaId): number {
  return AGENT_OUTPUT_SCHEMAS[id].maxBytes;
}

/** Output schema per runnable role. */
export const ROLE_OUTPUT_SCHEMA_IDS = {
  CEO: 'ceo.delegation',
  BUSINESS_ANALYST: 'business_analyst.requirements',
  PRODUCT_MANAGER: 'product_manager.backlog',
  ENGINEERING_LEAD: 'engineering_lead.technical_plan',
  UI_UX: 'ui_ux.design_spec',
  FRONTEND: 'engineer.code_change',
  BACKEND: 'engineer.code_change',
  SECURITY: 'engineer.code_change',
  QA: 'engineer.code_change',
} as const satisfies Record<AgentRole, AgentOutputSchemaId>;

/** The artifact kind a schema's accepted output is stored as; null for outputs that are not documents (CEO). */
export function artifactKindForSchema(id: AgentOutputSchemaId): ArtifactKind | null {
  switch (id) {
    case 'business_analyst.requirements':
      return ROLE_ARTIFACT_KINDS.BUSINESS_ANALYST;
    case 'product_manager.backlog':
      return ROLE_ARTIFACT_KINDS.PRODUCT_MANAGER;
    case 'engineering_lead.technical_plan':
      return ROLE_ARTIFACT_KINDS.ENGINEERING_LEAD;
    case 'ui_ux.design_spec':
      return ROLE_ARTIFACT_KINDS.UI_UX;
    case 'engineer.code_change':
      return ROLE_ARTIFACT_KINDS.FRONTEND;
    case 'qa.test_plan':
      return 'test_plan';
    case 'ceo.delegation':
    case 'security.review':
    case 'qa.review':
    case 'engineer.remediation':
    case 'security.release_review':
    case 'qa.release_verification':
      return null;
  }
}

/** A stored output parsed with the schema version it follows (C-1). Model-authored text: render as plain text. */
export type ParsedAgentOutput =
  | { schemaId: 'ceo.delegation'; version: 1; data: CeoDelegationOutput }
  | { schemaId: 'business_analyst.requirements'; version: 2; data: BusinessAnalystRequirementsOutput }
  | { schemaId: 'business_analyst.requirements'; version: 1; data: BusinessAnalystRequirementsV1Output }
  | { schemaId: 'product_manager.backlog'; version: 1; data: ProductManagerBacklogOutput }
  | { schemaId: 'engineering_lead.technical_plan'; version: 1; data: EngineeringLeadTechnicalPlanOutput }
  | { schemaId: 'ui_ux.design_spec'; version: 1; data: UiUxDesignSpecOutput }
  /**
   * `delivery` is present on a stored `code_change` artifact (pull request, merge commit, diff stats); null on a bare
   * output and on a no-change result (Phase 5: `noChange.rationale`, ADR 0014). `quality` (Phase 5) on merged changes.
   */
  | {
      schemaId: 'engineer.code_change';
      version: 1;
      data: EngineerCodeChangeOutput;
      delivery: CodeChangeDelivery | null;
      noChange?: { rationale: string } | null;
      quality?: CodeChangeQuality | null;
    }
  | { schemaId: 'qa.test_plan'; version: 1; data: QaTestPlanOutput }
  | { schemaId: 'security.review'; version: 1; data: SecurityReviewOutput }
  | { schemaId: 'qa.review'; version: 1; data: QaReviewOutput }
  | { schemaId: 'engineer.remediation'; version: 1; data: EngineerRemediationOutput }
  | { schemaId: 'security.release_review'; version: 1; data: SecurityReleaseReviewOutput }
  | { schemaId: 'qa.release_verification'; version: 1; data: QaReleaseVerificationOutput };

/**
 * Parses a stored output: the current version first, then (for requirements) the legacy v1 shape that Phase 2 runs
 * stored on tasks. Null when it matches neither (render it as raw data).
 */
export function parseAgentOutput(schemaId: string, output: unknown): ParsedAgentOutput | null {
  switch (schemaId) {
    case 'ceo.delegation': {
      const parsed = ceoDelegationOutputSchema.safeParse(output);
      return parsed.success ? { schemaId, version: 1, data: parsed.data } : null;
    }
    case 'business_analyst.requirements': {
      const v2 = businessAnalystRequirementsOutputSchema.safeParse(output);
      if (v2.success) return { schemaId, version: 2, data: v2.data };
      const v1 = businessAnalystRequirementsV1OutputSchema.safeParse(output);
      return v1.success ? { schemaId, version: 1, data: v1.data } : null;
    }
    case 'product_manager.backlog': {
      const parsed = productManagerBacklogOutputSchema.safeParse(output);
      return parsed.success ? { schemaId, version: 1, data: parsed.data } : null;
    }
    case 'engineering_lead.technical_plan': {
      const parsed = engineeringLeadTechnicalPlanOutputSchema.safeParse(output);
      return parsed.success ? { schemaId, version: 1, data: parsed.data } : null;
    }
    case 'ui_ux.design_spec': {
      const parsed = uiUxDesignSpecOutputSchema.safeParse(output);
      return parsed.success ? { schemaId, version: 1, data: parsed.data } : null;
    }
    case 'engineer.code_change': {
      const stored = codeChangeArtifactSchema.safeParse(output);
      if (stored.success) {
        const { delivery, noChange, quality, ...data } = stored.data;
        return { schemaId, version: 1, data, delivery, noChange: noChange ?? null, quality: quality ?? null };
      }
      const parsed = engineerCodeChangeOutputSchema.safeParse(output);
      return parsed.success ? { schemaId, version: 1, data: parsed.data, delivery: null, noChange: null, quality: null } : null;
    }
    case 'qa.test_plan': {
      const parsed = qaTestPlanOutputSchema.safeParse(output);
      return parsed.success ? { schemaId, version: 1, data: parsed.data } : null;
    }
    case 'security.review': {
      const parsed = securityReviewOutputSchema.safeParse(output);
      return parsed.success ? { schemaId, version: 1, data: parsed.data } : null;
    }
    case 'qa.review': {
      const parsed = qaReviewOutputSchema.safeParse(output);
      return parsed.success ? { schemaId, version: 1, data: parsed.data } : null;
    }
    case 'engineer.remediation': {
      const parsed = engineerRemediationOutputSchema.safeParse(output);
      return parsed.success ? { schemaId, version: 1, data: parsed.data } : null;
    }
    case 'security.release_review': {
      const parsed = securityReleaseReviewOutputSchema.safeParse(output);
      return parsed.success ? { schemaId, version: 1, data: parsed.data } : null;
    }
    case 'qa.release_verification': {
      const parsed = qaReleaseVerificationOutputSchema.safeParse(output);
      return parsed.success ? { schemaId, version: 1, data: parsed.data } : null;
    }
    default:
      return null;
  }
}

/** The planning order (PLANNING_ROLES): a role later in the list depends on every delegation of the roles before it. */
const PRECEDENCE: readonly AgentRole[] = PLANNING_ROLES;

/**
 * Merges the orchestrator's precedence edges BA → PM → ENGINEERING_LEAD into the CEO's `dependsOn` (REQ-6): a PM
 * delegation depends on every BA delegation, an Eng Lead one on every BA and PM delegation. The CEO's own edges are
 * kept first; added ones follow, without duplicates. Other roles are unchanged.
 */
export function mergePlanningPrecedence<T extends Pick<Delegation, 'key' | 'role' | 'dependsOn'>>(delegations: readonly T[]): T[] {
  return delegations.map((d) => {
    const rank = PRECEDENCE.indexOf(d.role);
    if (rank <= 0) return { ...d, dependsOn: [...d.dependsOn] };
    const upstream = delegations
      .filter((other) => {
        const otherRank = PRECEDENCE.indexOf(other.role);
        return otherRank >= 0 && otherRank < rank;
      })
      .sort((a, b) => PRECEDENCE.indexOf(a.role) - PRECEDENCE.indexOf(b.role));
    const dependsOn = [...d.dependsOn];
    for (const other of upstream) if (!dependsOn.includes(other.key)) dependsOn.push(other.key);
    return { ...d, dependsOn };
  });
}

/** CEO plan rules beyond the schema (REQ-6, A-3, A-5). Issues are formatted like Zod issues (`path: message`). */
function findPlanRuleIssues(output: CeoDelegationOutput): string[] {
  const issues: string[] = [];
  const count = (role: AgentRole) => output.delegations.filter((d) => d.role === role).length;
  for (const role of PRECEDENCE) {
    const n = count(role);
    if (n > 1) issues.push(`delegations: Delegate at most one ${role} task per plan (found ${n}).`);
  }
  for (const role of ['UI_UX', 'FRONTEND', 'BACKEND', 'SECURITY', 'QA'] as const) {
    if (count(role) > 0) {
      issues.push(`delegations: Do not delegate ${role} work; the ENGINEERING_LEAD plans engineering tasks in its technical plan.`);
    }
  }
  if (count('BUSINESS_ANALYST') === 0) {
    for (const role of ['PRODUCT_MANAGER', 'ENGINEERING_LEAD'] as const) {
      if (count(role) > 0) issues.push(`delegations: A ${role} delegation needs a BUSINESS_ANALYST delegation in the same plan.`);
    }
  }
  for (const message of findDelegationGraphIssues(mergePlanningPrecedence(output.delegations))) {
    issues.push(`delegations: ${message} (The orchestrator runs BUSINESS_ANALYST, then PRODUCT_MANAGER, then ENGINEERING_LEAD.)`);
  }
  return issues;
}

/** Data the orchestrator supplies for the checks that need more than the output itself (C-3). */
export interface OutputAcceptanceContext {
  /**
   * Stable ids the output may cite, taken from the full input artifacts (REQ-5, A-7). Required for the PM and the Eng
   * Lead: without it their output is rejected (fail closed, S2).
   */
  referenceIds?: readonly string[];
  /**
   * Coding runs (Phase 4): the task has acceptance criteria, so `testsAdded` must name at least one test file (which
   * the orchestrator then checks against the real diff), unless `changedPaths` shows a documentation-only change.
   */
  requireTests?: boolean;
  /**
   * The paths the change really touches, from git (never the agent's claim). When every one is documentation
   * (`isDocumentationPath`), no test is required. Absent or empty: nothing proves that, so the rule stays strict.
   */
  changedPaths?: readonly string[];
  /** The role producing the output: `noChangeRationale` is accepted from SECURITY and QA only (A-22). */
  role?: AgentRole;
  /** `qa.test_plan`: the keys of the input technical plan's engineering tasks (fail closed when absent). */
  taskKeys?: readonly string[];
  /** `engineer.remediation`: the ids of the defects sent; `addressed` lists each exactly once (REQ-44). */
  remediationDefectIds?: readonly string[];
  /** `security.review` and `qa.review`: what the references are checked against (fail closed when absent, REQ-39). */
  review?: ReviewReferenceContext;
  /** Phase 6 release reviews: what their references are checked against (fail closed when absent, REQ-54). */
  releaseReview?: ReleaseReviewReferenceContext;
}

/** The facts a release review's references are checked against (REQ-54). */
export interface ReleaseReviewReferenceContext {
  /** Tracked files of the release commit: path → line count. */
  trackedFiles: ReadonlyMap<string, number>;
  /** Every requirement and story id given to the reviewer (US, FR, NFR, ST). */
  traceIds: readonly string[];
  /** QA: the `must` ids; `criteria` lists each exactly once. */
  mustIds: readonly string[];
  /** QA: the names of the parsed smoke tests (`smoke_test` evidence refs). */
  smokeTests: readonly string[];
  /** QA: the test plan's case ids (`test_case` evidence refs). */
  testCaseIds: readonly string[];
  /** Open release defects of the reviewer's source sent in the prompt: `previousDefects` lists each exactly once. */
  openDefectIds: readonly string[];
}

/** The facts a review's references are checked against (REQ-39). */
export interface ReviewReferenceContext {
  /** Tracked files of the reviewed head: path → line count. */
  trackedFiles: ReadonlyMap<string, number>;
  /** QA: the task's acceptance criteria count (indexes 1..n). */
  criteriaCount: number;
  /** QA: the test case ids sent for this task. */
  testCaseIds: readonly string[];
  /** The open defects of the reviewer's source sent in the prompt: `previousDefects` lists each exactly once (A-17). */
  openDefectIds: readonly string[];
  /**
   * Each open defect's identity (`reviewDefectIdentity`, by id): a defect the output marks `fixed` while one of its own
   * findings (or, QA, a `not_covered` criterion) has the same identity is a contradiction the reviewer must correct (CR-1).
   */
  openDefectIdentities?: ReadonlyMap<string, string>;
}

/**
 * A review finding's identity: category, path, CWE and the normalized title (case and spacing). The defect fingerprint
 * is sha256 of `<source>|<identity>` (A-16); the same identity re-reports the same defect.
 */
export function reviewDefectIdentity(input: { category: string; path: string | null | undefined; cwe: string | null | undefined; title: string }): string {
  const title = input.title.trim().toLowerCase().replace(/\s+/g, ' ');
  return `${input.category}|${input.path ?? ''}|${input.cwe ?? ''}|${title}`;
}

/** The title of the `high` missing-test finding synthesized for a `not_covered` acceptance criterion (REQ-40). */
export function missingTestTitle(criterionIndex: number): string {
  return `Acceptance criterion ${criterionIndex} has no test`;
}

/**
 * A documentation file, for the tests rule of coding runs: Markdown anywhere (`*.md`, `*.markdown`), a README with no
 * extension or a plain-text one, or, under the root `docs/` (any depth), a text document (`.txt`, `.rst`, `.adoc`) or
 * an image (`.png`, `.jpg`, `.jpeg`, `.gif`, `.svg`, `.webp`). Case-insensitive. Code files are never documentation,
 * under `docs/` too (a generator script there can run in the build), JSDoc-only edits included.
 */
export function isDocumentationPath(path: string): boolean {
  const lower = path.toLowerCase();
  const base = lower.split('/').at(-1) ?? '';
  if (/\.(md|markdown)$/.test(base) || /^readme(\.(txt|rst|adoc))?$/.test(base)) return true;
  return lower.startsWith('docs/') && /\.(txt|rst|adoc|png|jpe?g|gif|svg|webp)$/.test(base);
}

const MISSING_REFERENCE_CONTEXT = '(root): The input artifacts this output must cite were not supplied, so its references cannot be checked.';

/**
 * Checks a schema-valid output against the rules Zod cannot see (C-3): the CEO plan rules (REQ-6) and the
 * cross-artifact references of the PM and Eng Lead (REQ-5). The runtime runs it inside the corrective-call loop and
 * the orchestrator again before accepting a result (REQ-14). Returns issues as `path: message`; empty when valid.
 */
export function findOutputAcceptanceIssues(schemaId: AgentOutputSchemaId, output: unknown, context: OutputAcceptanceContext): string[] {
  switch (schemaId) {
    case 'ceo.delegation':
      return findPlanRuleIssues(output as CeoDelegationOutput);
    case 'business_analyst.requirements':
      return [];
    case 'product_manager.backlog': {
      if (!context.referenceIds) return [MISSING_REFERENCE_CONTEXT];
      const allowed = new Set(context.referenceIds);
      const issues: string[] = [];
      const unknown = (path: string, ids: readonly string[]) => {
        for (const id of ids) if (!allowed.has(id)) issues.push(`${path}: Unknown requirement id "${id}" (not in the input requirements).`);
      };
      (output as ProductManagerBacklogOutput).epics.forEach((epic, e) => {
        unknown(`epics.${e}.requirementIds`, epic.requirementIds);
        epic.stories.forEach((story, s) => unknown(`epics.${e}.stories.${s}.requirementIds`, story.requirementIds));
      });
      return issues;
    }
    case 'engineering_lead.technical_plan': {
      if (!context.referenceIds) return [MISSING_REFERENCE_CONTEXT];
      const allowed = new Set(context.referenceIds);
      const issues: string[] = [];
      (output as EngineeringLeadTechnicalPlanOutput).engineeringTasks.forEach((task, t) => {
        for (const id of task.traceIds) {
          if (!allowed.has(id)) issues.push(`engineeringTasks.${t}.traceIds: Unknown trace id "${id}" (not in the input artifacts).`);
        }
      });
      return issues;
    }
    case 'ui_ux.design_spec': {
      if (!context.referenceIds) return [MISSING_REFERENCE_CONTEXT];
      const allowed = new Set(context.referenceIds);
      const issues: string[] = [];
      (output as UiUxDesignSpecOutput).screens.forEach((screen, i) => {
        for (const id of screen.storyIds) {
          if (!allowed.has(id)) issues.push(`screens.${i}.storyIds: Unknown story id "${id}" (not in the input backlog).`);
        }
      });
      return issues;
    }
    case 'engineer.code_change': {
      const change = output as EngineerCodeChangeOutput;
      if (change.noChangeRationale !== undefined) {
        if (context.role !== undefined && !NO_CHANGE_ROLES.includes(context.role)) {
          return ['noChangeRationale: Only SECURITY and QA tasks may answer with a reason instead of a change; change the files with your file tools.'];
        }
        return [];
      }
      const documentationOnly = (context.changedPaths?.length ?? 0) > 0 && (context.changedPaths ?? []).every(isDocumentationPath);
      if (context.requireTests && !documentationOnly && change.testsAdded.length === 0) {
        return ['testsAdded: Name at least one test file you added or changed for the acceptance criteria.'];
      }
      return [];
    }
    case 'engineer.remediation': {
      const sent = context.remediationDefectIds;
      if (!sent) return ['(root): The defects this output must address were not supplied, so it cannot be checked.'];
      return exactlyOnceIssues('addressed', (output as EngineerRemediationOutput).addressed.map((a) => a.defectId), sent, 'defect', 'defects');
    }
    case 'qa.test_plan': {
      if (!context.referenceIds || !context.taskKeys) return [MISSING_REFERENCE_CONTEXT];
      const allowed = new Set(context.referenceIds);
      // The input technical plan is the Eng Lead's: it never holds the orchestrator's own test plan task.
      const keys = new Set(context.taskKeys);
      const issues: string[] = [];
      (output as QaTestPlanOutput).testCases.forEach((testCase, i) => {
        for (const id of testCase.traceIds) {
          if (!allowed.has(id)) issues.push(`testCases.${i}.traceIds: Unknown trace id "${id}" (not in the input requirements or backlog).`);
        }
        for (const key of testCase.taskKeys) {
          if (!keys.has(key)) issues.push(`testCases.${i}.taskKeys: Unknown task key "${key}" (not an engineering task of the input technical plan).`);
        }
      });
      return issues;
    }
    case 'security.review':
    case 'qa.review': {
      if (!context.review) return [MISSING_REFERENCE_CONTEXT];
      return reviewReferenceIssues(schemaId, output as SecurityReviewOutput | QaReviewOutput, context.review);
    }
    case 'security.release_review':
    case 'qa.release_verification': {
      if (!context.releaseReview) return [MISSING_REFERENCE_CONTEXT];
      return releaseReviewReferenceIssues(schemaId, output as SecurityReleaseReviewOutput | QaReleaseVerificationOutput, context.releaseReview);
    }
  }
}

/** Fail-closed reference checks of a release review (REQ-54): paths, lines, trace ids, evidence and earlier defects. */
function releaseReviewReferenceIssues(
  schemaId: 'security.release_review' | 'qa.release_verification',
  output: SecurityReleaseReviewOutput | QaReleaseVerificationOutput,
  ctx: ReleaseReviewReferenceContext,
): string[] {
  const issues: string[] = [];
  const checkLocation = (where: string, path: string | undefined, line: number | undefined, endLine?: number) => {
    if (path === undefined) return;
    const lines = ctx.trackedFiles.get(path);
    if (lines === undefined) {
      issues.push(`${where}.path: "${path}" is not a tracked file of the release commit.`);
      return;
    }
    if (line !== undefined && line > lines) issues.push(`${where}.line: Line ${line} is past the end of "${path}" (${lines} lines).`);
    if (endLine !== undefined && (line === undefined || endLine < line || endLine > lines)) {
      issues.push(`${where}.endLine: endLine must be at least line and at most ${lines} for "${path}".`);
    }
  };
  if (schemaId === 'security.release_review') {
    (output as SecurityReleaseReviewOutput).findings.forEach((f, i) => checkLocation(`findings.${i}`, f.path, f.line, f.endLine));
  } else {
    const qa = output as QaReleaseVerificationOutput;
    qa.findings.forEach((f, i) => checkLocation(`findings.${i}`, f.path, f.line));
    const known = new Set(ctx.traceIds);
    const smoke = new Set(ctx.smokeTests);
    const cases = new Set(ctx.testCaseIds);
    const seen = new Set<string>();
    qa.criteria.forEach((criterion, i) => {
      if (!known.has(criterion.traceId)) {
        issues.push(`criteria.${i}.traceId: Unknown id "${criterion.traceId}" (not among the requirement and story ids sent to you; ${validIdsHint(ctx.traceIds)}).`);
      }
      else if (seen.has(criterion.traceId)) issues.push(`criteria.${i}.traceId: "${criterion.traceId}" is listed more than once.`);
      seen.add(criterion.traceId);
      if (criterion.status === 'not_testable' && criterion.notes.trim() === '') issues.push(`criteria.${i}.notes: Explain why "${criterion.traceId}" is not testable.`);
      criterion.evidence.forEach((evidence, j) => {
        const where = `criteria.${i}.evidence.${j}.ref`;
        if (evidence.kind === 'smoke_test' && !smoke.has(evidence.ref)) {
          issues.push(`${where}: Unknown smoke test "${evidence.ref}" (not among the parsed smoke results; ${validIdsHint(ctx.smokeTests)}).`);
        }
        if (evidence.kind === 'test_case' && !cases.has(evidence.ref)) issues.push(`${where}: Unknown test case "${evidence.ref}" (not in the test plan; ${validIdsHint(ctx.testCaseIds)}).`);
        if (evidence.kind === 'unit_test' && !(ctx.trackedFiles.has(evidence.ref) && isTestPath(evidence.ref))) {
          issues.push(`${where}: "${evidence.ref}" is not a tracked test file of the release commit.`);
        }
        if (evidence.kind === 'code' && !ctx.trackedFiles.has(evidence.ref)) issues.push(`${where}: "${evidence.ref}" is not a tracked file of the release commit.`);
      });
    });
    for (const id of ctx.mustIds) if (!seen.has(id)) issues.push(`criteria: The must id "${id}" is missing; list every must requirement and story exactly once.`);
  }
  issues.push(...exactlyOnceIssues('previousDefects', output.previousDefects.map((d) => d.defectId), ctx.openDefectIds, 'defect', 'defects'));
  return issues;
}

/** How many valid ids an "Unknown … id" issue lists before it elides the rest, so a large set cannot blow up the correction prompt. */
const VALID_IDS_HINT_LIMIT = 20;

/** The valid ids an "Unknown … id" issue names, so a correction can pick one instead of guessing again (REQ-39 stays fail-closed). */
function validIdsHint(valid: readonly string[]): string {
  const ids = [...new Set(valid)];
  if (ids.length === 0) return 'none were sent to you';
  const shown = ids.slice(0, VALID_IDS_HINT_LIMIT).map((id) => JSON.stringify(id));
  return `use one of: ${shown.join(', ')}${ids.length > VALID_IDS_HINT_LIMIT ? `, … (${ids.length - VALID_IDS_HINT_LIMIT} more)` : ''}`;
}

/** Issues when `listed` does not name every id of `expected` exactly once, or names another one. */
function exactlyOnceIssues(path: string, listed: readonly string[], expected: readonly string[], noun: string, pluralNoun: string): string[] {
  const issues: string[] = [];
  const wanted = new Set(expected);
  const seen = new Set<string>();
  for (const id of listed) {
    if (!wanted.has(id)) issues.push(`${path}: Unknown ${noun} id "${id}" (not among the ${pluralNoun} sent to you; ${validIdsHint(expected)}).`);
    else if (seen.has(id)) issues.push(`${path}: The ${noun} "${id}" is listed more than once.`);
    seen.add(id);
  }
  for (const id of expected) if (!seen.has(id)) issues.push(`${path}: The ${noun} "${id}" is missing; list every ${noun} sent to you exactly once.`);
  return issues;
}

/** Fail-closed reference checks of a review output (REQ-39): paths, lines, criteria, test cases and earlier defects. */
function reviewReferenceIssues(schemaId: 'security.review' | 'qa.review', output: SecurityReviewOutput | QaReviewOutput, ctx: ReviewReferenceContext): string[] {
  const issues: string[] = [];
  const checkLocation = (where: string, path: string | undefined, line: number | undefined, endLine?: number) => {
    if (path === undefined) return;
    const lines = ctx.trackedFiles.get(path);
    if (lines === undefined) {
      issues.push(`${where}.path: "${path}" is not a tracked file of the reviewed commit.`);
      return;
    }
    if (line !== undefined && line > lines) issues.push(`${where}.line: Line ${line} is past the end of "${path}" (${lines} lines).`);
    if (endLine !== undefined && (line === undefined || endLine < line || endLine > lines)) {
      issues.push(`${where}.endLine: endLine must be at least line and at most ${lines} for "${path}".`);
    }
  };
  if (schemaId === 'security.review') {
    (output as SecurityReviewOutput).findings.forEach((finding, i) => checkLocation(`findings.${i}`, finding.path, finding.line, finding.endLine));
  } else {
    const qa = output as QaReviewOutput;
    qa.findings.forEach((finding, i) => checkLocation(`findings.${i}`, finding.path, finding.line));
    const expected = Array.from({ length: ctx.criteriaCount }, (_, i) => String(i + 1));
    issues.push(...exactlyOnceIssues('criteria', qa.criteria.map((c) => String(c.index)), expected, 'acceptance criterion', 'acceptance criteria'));
    const cases = new Set(ctx.testCaseIds);
    qa.criteria.forEach((criterion, i) => {
      if (criterion.status === 'not_testable' && criterion.notes.trim() === '') issues.push(`criteria.${i}.notes: Explain why the criterion is not testable.`);
      for (const id of criterion.testCaseIds) if (!cases.has(id)) issues.push(`criteria.${i}.testCaseIds: Unknown test case "${id}" (not among this task's test cases; ${validIdsHint(ctx.testCaseIds)}).`);
      criterion.tests.forEach((test, j) => {
        if (!ctx.trackedFiles.has(test.path)) issues.push(`criteria.${i}.tests.${j}.path: "${test.path}" is not a tracked file of the reviewed commit.`);
      });
    });
  }
  issues.push(...exactlyOnceIssues('previousDefects', output.previousDefects.map((d) => d.defectId), ctx.openDefectIds, 'defect', 'defects'));
  if (ctx.openDefectIdentities && ctx.openDefectIdentities.size > 0) {
    // CR-1: what this review reports, by identity (its findings, and QA's not_covered criteria as missing-test findings).
    const reported = new Map<string, string>();
    output.findings.forEach((f, i) => {
      const identity = reviewDefectIdentity({ category: f.category, path: f.path, cwe: 'cwe' in f ? f.cwe : null, title: f.title });
      if (!reported.has(identity)) reported.set(identity, `findings.${i}`);
    });
    if (schemaId === 'qa.review') {
      (output as QaReviewOutput).criteria.forEach((c, i) => {
        if (c.status !== 'not_covered') return;
        const identity = reviewDefectIdentity({ category: 'missing_test', path: null, cwe: null, title: missingTestTitle(c.index) });
        if (!reported.has(identity)) reported.set(identity, `criteria.${i}`);
      });
    }
    output.previousDefects.forEach((d, i) => {
      if (d.status !== 'fixed') return;
      const identity = ctx.openDefectIdentities?.get(d.defectId);
      const where = identity === undefined ? undefined : reported.get(identity);
      if (where === undefined) return;
      issues.push(
        `previousDefects.${i}.status: The defect "${d.defectId}" is marked fixed, but "${where}" of this review reports the same problem again. Mark it still_present, or remove that entry if the defect really is fixed.`,
      );
    });
  }
  return issues;
}

/** The full stable-id index of a stored planning document (never truncated; REQ-9). */
export function artifactStableIds(schemaId: AgentOutputSchemaId, output: unknown): string[] {
  switch (schemaId) {
    case 'business_analyst.requirements': {
      const value = output as BusinessAnalystRequirementsOutput;
      return [
        ...value.userStories.map((s) => s.id),
        ...value.functionalRequirements.map((r) => r.id),
        ...value.nonFunctionalRequirements.map((r) => r.id),
      ];
    }
    case 'product_manager.backlog': {
      const value = output as ProductManagerBacklogOutput;
      return value.epics.flatMap((epic) => [epic.id, ...epic.stories.map((s) => s.id)]);
    }
    case 'ui_ux.design_spec':
      return (output as UiUxDesignSpecOutput).screens.map((screen) => screen.id);
    default:
      return [];
  }
}

/**
 * The ids a role may cite, from its input artifacts (A-7): the PM cites requirement ids (US, FR, NFR); the Eng Lead and
 * the QA test plan requirement and story ids (US, FR, NFR, ST); the UI/UX agent backlog story ids (ST, Phase 4 REQ-6).
 */
export function allowedReferenceIds(role: AgentRole, inputs: readonly { kind: ArtifactKind; ids: readonly string[] }[]): string[] {
  const pattern =
    role === 'PRODUCT_MANAGER'
      ? STABLE_ID_PATTERNS.requirementRef
      : role === 'ENGINEERING_LEAD' || role === 'QA'
        ? STABLE_ID_PATTERNS.traceRef
        : role === 'UI_UX'
          ? STABLE_ID_PATTERNS.story
          : null;
  if (!pattern) return [];
  const ids: string[] = [];
  for (const input of inputs) for (const id of input.ids) if (pattern.test(id) && !ids.includes(id)) ids.push(id);
  return ids;
}

export interface OutputJsonSchema {
  type: 'object';
  additionalProperties: false;
  [key: string]: unknown;
}

/**
 * Draft-07 JSON Schema for a role's output, inlined (no $ref) so it can be passed to `claude --json-schema`. For
 * `engineer.code_change`, `noChangeRationale` is offered to SECURITY and QA only (A-22); without a role it is included.
 */
export function outputJsonSchema(id: AgentOutputSchemaId, role?: AgentRole): OutputJsonSchema {
  const source =
    id === 'engineer.code_change' && role !== undefined && !NO_CHANGE_ROLES.includes(role) ? engineerCodeChangeWithoutRationaleSchema : AGENT_OUTPUT_SCHEMAS[id].schema;
  const { $schema: _ignored, ...schema } = z.toJSONSchema(source, {
    target: 'draft-7',
    reused: 'inline',
    io: 'output',
  }) as Record<string, unknown>;
  return schema as OutputJsonSchema;
}
