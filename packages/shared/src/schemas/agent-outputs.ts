import { z } from 'zod';
import { AGENT_ROLES, type AgentRole } from '../agents.ts';
import { type ArtifactKind, PLANNING_ROLES, ROLE_ARTIFACT_KINDS } from '../orchestration.ts';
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

/**
 * What a frontend or backend agent returns after editing its workspace (Phase 4, `engineer.code_change` v1). The
 * files changed are taken from the workspace diff by the orchestrator, never from this claim; every `testsAdded` path
 * must be among them.
 */
export const engineerCodeChangeOutputSchema = z.strictObject({
  summary: text(4000),
  approach: text(4000),
  testsAdded: z.array(repoPathSchema).max(60),
  followUps: z.array(text(2000)).max(20),
});
export type EngineerCodeChangeOutput = z.infer<typeof engineerCodeChangeOutputSchema>;

/** What the orchestrator adds to an accepted code change when it stores it as a `code_change` artifact. */
export const codeChangeDeliverySchema = z.strictObject({
  pullRequestNumber: z.number().int().positive(),
  branch: z.string().min(1).max(200),
  mergedSha: z.string().regex(/^[0-9a-f]{40}$/),
  files: diffStatsSchema,
});
export type CodeChangeDelivery = z.infer<typeof codeChangeDeliverySchema>;

/** The stored `code_change` artifact: the agent's output plus the orchestrator's delivery record. */
export const codeChangeArtifactSchema = engineerCodeChangeOutputSchema.extend({ delivery: codeChangeDeliverySchema });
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
} as const satisfies Partial<Record<AgentRole, AgentOutputSchemaId>>;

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
    case 'ceo.delegation':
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
  /** `delivery` is present on a stored `code_change` artifact (pull request, merge commit, diff stats); null on a bare output. */
  | { schemaId: 'engineer.code_change'; version: 1; data: EngineerCodeChangeOutput; delivery: CodeChangeDelivery | null };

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
        const { delivery, ...data } = stored.data;
        return { schemaId, version: 1, data, delivery };
      }
      const parsed = engineerCodeChangeOutputSchema.safeParse(output);
      return parsed.success ? { schemaId, version: 1, data: parsed.data, delivery: null } : null;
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
  for (const role of ['UI_UX', 'FRONTEND', 'BACKEND'] as const) {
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
      const documentationOnly = (context.changedPaths?.length ?? 0) > 0 && (context.changedPaths ?? []).every(isDocumentationPath);
      if (context.requireTests && !documentationOnly && (output as EngineerCodeChangeOutput).testsAdded.length === 0) {
        return ['testsAdded: Name at least one test file you added or changed for the acceptance criteria.'];
      }
      return [];
    }
  }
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
 * The ids a role may cite, from its input artifacts (A-7): the PM cites requirement ids (US, FR, NFR); the Eng Lead
 * requirement and story ids (US, FR, NFR, ST); the UI/UX agent backlog story ids (ST, Phase 4 REQ-6).
 */
export function allowedReferenceIds(role: AgentRole, inputs: readonly { kind: ArtifactKind; ids: readonly string[] }[]): string[] {
  const pattern =
    role === 'PRODUCT_MANAGER'
      ? STABLE_ID_PATTERNS.requirementRef
      : role === 'ENGINEERING_LEAD'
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

/** Draft-07 JSON Schema for a role's output, inlined (no $ref) so it can be passed to `claude --json-schema`. */
export function outputJsonSchema(id: AgentOutputSchemaId): OutputJsonSchema {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(AGENT_OUTPUT_SCHEMAS[id].schema, {
    target: 'draft-7',
    reused: 'inline',
    io: 'output',
  }) as Record<string, unknown>;
  return schema as OutputJsonSchema;
}
