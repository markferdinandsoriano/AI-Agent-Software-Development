import { describe, expect, it } from 'vitest';
import {
  AGENT_OUTPUT_SCHEMAS,
  agentOutputMaxBytes,
  allowedReferenceIds,
  artifactStableIds,
  businessAnalystRequirementsOutputSchema,
  businessAnalystRequirementsV1OutputSchema,
  engineeringLeadTechnicalPlanOutputSchema,
  findOutputAcceptanceIssues,
  mergePlanningPrecedence,
  outputJsonSchema,
  parseAgentOutput,
  productManagerBacklogOutputSchema,
  ROLE_OUTPUT_SCHEMA_IDS,
} from './agent-outputs.ts';
import type { Delegation } from './agent-outputs.ts';
import { blockedReasonForRole, LATER_PHASE_BLOCKED_REASONS, RUNNABLE_AGENT_ROLES } from '../orchestration.ts';

const ba = {
  summary: 'Requirements for a todo app.',
  userStories: [
    { id: 'US-1', asA: 'user', iWant: 'to add todos', soThat: 'I remember', acceptanceCriteria: ['A todo is saved.'] },
  ],
  functionalRequirements: [{ id: 'FR-1', statement: 'Users can add todos.', priority: 'must' }],
  nonFunctionalRequirements: [{ id: 'NFR-1', statement: 'Pages load in under 2 seconds.' }],
  assumptions: [],
  openQuestions: [],
};

const story = (id: string, requirementIds = ['FR-1']) => ({
  id,
  title: `Story ${id}`,
  asA: 'user',
  iWant: 'x',
  soThat: 'y',
  acceptanceCriteria: ['It works.'],
  priority: 'must',
  estimate: 's',
  requirementIds,
});

const backlog = {
  summary: 'Backlog.',
  epics: [{ id: 'EP-1', title: 'Todos', goal: 'Manage todos', requirementIds: ['US-1'], stories: [story('ST-1'), story('ST-2', ['NFR-1'])] }],
  releasePlan: [{ name: 'MVP', storyIds: ['ST-1', 'ST-2'] }],
  risks: [],
  assumptions: [],
  openQuestions: [],
};

const engTask = (key: string, dependsOn: string[] = [], role = 'BACKEND', traceIds = ['ST-1']) => ({
  key,
  role,
  title: `Task ${key}`,
  objective: 'Build it.',
  acceptanceCriteria: ['Done.'],
  traceIds,
  estimate: 'm',
  dependsOn,
});

const plan = {
  summary: 'Plan.',
  architecture: {
    overview: 'A web app.',
    components: [{ name: 'API', responsibility: 'Serves data', technology: 'Fastify' }],
    dataModel: [{ entity: 'Todo', fields: ['id', 'title'], notes: '' }],
    integrations: [],
  },
  decisions: [{ title: 'DB', choice: 'PostgreSQL', rationale: 'Relational', alternatives: ['SQLite'] }],
  nonFunctional: [{ concern: 'Performance', approach: 'Index queries' }],
  engineeringTasks: [engTask('api'), engTask('ui', ['api'], 'FRONTEND', ['US-1', 'FR-1'])],
  risks: [],
  openQuestions: [],
};

const delegation = (key: string, role: Delegation['role'], dependsOn: string[] = []) => ({
  key,
  role,
  title: key,
  objective: 'o',
  acceptanceCriteria: ['c'],
  dependsOn,
});

describe('Phase 3 vocabulary', () => {
  it('runs the planning and (Phase 4) engineering roles and blocks security and QA until phase 5', () => {
    expect(RUNNABLE_AGENT_ROLES).toEqual(['CEO', 'BUSINESS_ANALYST', 'PRODUCT_MANAGER', 'ENGINEERING_LEAD', 'UI_UX', 'FRONTEND', 'BACKEND']);
    expect(ROLE_OUTPUT_SCHEMA_IDS).toEqual({
      CEO: 'ceo.delegation',
      BUSINESS_ANALYST: 'business_analyst.requirements',
      PRODUCT_MANAGER: 'product_manager.backlog',
      ENGINEERING_LEAD: 'engineering_lead.technical_plan',
      UI_UX: 'ui_ux.design_spec',
      FRONTEND: 'engineer.code_change',
      BACKEND: 'engineer.code_change',
    });
    for (const role of ['UI_UX', 'FRONTEND', 'BACKEND'] as const) expect(blockedReasonForRole(role)).toBeNull();
    for (const role of ['SECURITY', 'QA'] as const) expect(blockedReasonForRole(role)).toBe('role_not_runnable_until_phase_5');
    expect(blockedReasonForRole('PRODUCT_MANAGER')).toBeNull();
    expect(LATER_PHASE_BLOCKED_REASONS).toContain('role_not_runnable_until_phase_3');
  });
});

describe('business_analyst.requirements v2 (REQ-1)', () => {
  it('accepts stable ids and is registered as version 2', () => {
    expect(businessAnalystRequirementsOutputSchema.safeParse(ba).success).toBe(true);
    expect(AGENT_OUTPUT_SCHEMAS['business_analyst.requirements'].version).toBe(2);
  });

  it('rejects malformed and duplicate ids', () => {
    const bad = [
      { ...ba, userStories: [{ ...ba.userStories[0], id: 'story-1' }] },
      { ...ba, functionalRequirements: [{ id: 'REQ-1', statement: 'x', priority: 'must' }] },
      { ...ba, nonFunctionalRequirements: ['Fast'] },
      { ...ba, functionalRequirements: [ba.functionalRequirements[0], ba.functionalRequirements[0]] },
      { ...ba, userStories: [{ ...ba.userStories[0], acceptanceCriteria: [] }] },
    ];
    for (const output of bad) expect(businessAnalystRequirementsOutputSchema.safeParse(output).success, JSON.stringify(output)).toBe(false);
    const duplicate = businessAnalystRequirementsOutputSchema.safeParse({
      ...ba,
      functionalRequirements: [ba.functionalRequirements[0], ba.functionalRequirements[0]],
    });
    expect(duplicate.error?.issues.map((i) => i.message).join(' ')).toMatch(/Duplicate id "FR-1"/);
  });

  it('keeps v1 outputs readable through the legacy parser (A-1)', () => {
    const v1 = { ...ba, userStories: [{ asA: 'u', iWant: 'w', soThat: 's', acceptanceCriteria: ['a'] }], nonFunctionalRequirements: ['Fast'] };
    expect(businessAnalystRequirementsV1OutputSchema.safeParse(v1).success).toBe(true);
    expect(parseAgentOutput('business_analyst.requirements', v1)).toMatchObject({ version: 1 });
    expect(parseAgentOutput('business_analyst.requirements', ba)).toMatchObject({ version: 2, data: ba });
    expect(parseAgentOutput('business_analyst.requirements', { nope: true })).toBeNull();
    expect(parseAgentOutput('unknown.schema', ba)).toBeNull();
  });
});

describe('product_manager.backlog v1 (REQ-2)', () => {
  it('accepts a valid backlog', () => {
    expect(productManagerBacklogOutputSchema.safeParse(backlog).success).toBe(true);
  });

  it('names duplicate ids, missing requirement ids, stories without criteria and unknown release stories', () => {
    const issues = (output: unknown) =>
      productManagerBacklogOutputSchema.safeParse(output).error?.issues.map((i) => i.message).join(' | ') ?? '';
    const epic = backlog.epics[0]!;
    expect(issues({ ...backlog, epics: [{ ...epic, stories: [story('ST-1'), story('ST-1')] }] })).toMatch(/Duplicate id "ST-1"/);
    expect(issues({ ...backlog, epics: [epic, { ...epic, stories: [story('ST-9')] }] })).toMatch(/Duplicate id "EP-1"/);
    expect(productManagerBacklogOutputSchema.safeParse({ ...backlog, epics: [{ ...epic, stories: [story('ST-1', [])] }] }).success).toBe(false);
    expect(
      productManagerBacklogOutputSchema.safeParse({ ...backlog, epics: [{ ...epic, stories: [{ ...story('ST-1'), acceptanceCriteria: [] }] }] }).success,
    ).toBe(false);
    expect(issues({ ...backlog, releasePlan: [{ name: 'MVP', storyIds: ['ST-7'] }] })).toMatch(/unknown story "ST-7"/);
  });

  it('caps stories at 150 in total', () => {
    const epics = Array.from({ length: 6 }, (_, e) => ({
      id: `EP-${e + 1}`,
      title: 't',
      goal: 'g',
      requirementIds: [],
      stories: Array.from({ length: 26 }, (_, s) => story(`ST-${e * 26 + s + 1}`)),
    }));
    expect(productManagerBacklogOutputSchema.safeParse({ ...backlog, epics, releasePlan: [] }).error?.issues[0]?.message).toMatch(/150/);
  });
});

describe('engineering_lead.technical_plan v1 (REQ-3)', () => {
  it('accepts a valid plan', () => {
    expect(engineeringLeadTechnicalPlanOutputSchema.safeParse(plan).success).toBe(true);
  });

  it('rejects cycles, unknown or self dependencies, bad roles, empty traceIds and more than 40 tasks', () => {
    const invalid = [
      { ...plan, engineeringTasks: [engTask('a', ['b']), engTask('b', ['a'])] },
      { ...plan, engineeringTasks: [engTask('a', ['zzz'])] },
      { ...plan, engineeringTasks: [engTask('a', ['a'])] },
      { ...plan, engineeringTasks: [engTask('a'), engTask('a')] },
      { ...plan, engineeringTasks: [engTask('a', [], 'PRODUCT_MANAGER')] },
      { ...plan, engineeringTasks: [engTask('a', [], 'BACKEND', [])] },
      { ...plan, engineeringTasks: [{ ...engTask('a'), estimate: 'huge' }] },
      { ...plan, engineeringTasks: Array.from({ length: 41 }, (_, i) => engTask(`t${i}`)) },
    ];
    for (const output of invalid) {
      expect(engineeringLeadTechnicalPlanOutputSchema.safeParse(output).success, JSON.stringify(output.engineeringTasks.slice(0, 2))).toBe(false);
    }
    const cycle = engineeringLeadTechnicalPlanOutputSchema.safeParse({ ...plan, engineeringTasks: [engTask('a', ['b']), engTask('b', ['a'])] });
    expect(cycle.error?.issues[0]?.message).toMatch(/cycle/);
  });
});

describe('output size caps (REQ-4)', () => {
  it('allows 256 KB for planning outputs and 64 KB for the CEO', () => {
    expect(agentOutputMaxBytes('ceo.delegation')).toBe(64 * 1024);
    for (const id of ['business_analyst.requirements', 'product_manager.backlog', 'engineering_lead.technical_plan'] as const) {
      expect(agentOutputMaxBytes(id)).toBe(256 * 1024);
    }
  });

  it('keeps every JSON schema small enough for one argv entry (C-7)', () => {
    for (const id of Object.keys(AGENT_OUTPUT_SCHEMAS) as (keyof typeof AGENT_OUTPUT_SCHEMAS)[]) {
      const schema = JSON.stringify(outputJsonSchema(id));
      expect(schema).not.toMatch(/"\$ref"/);
      expect(schema.length, id).toBeLessThan(32_000);
    }
  });
});

describe('planning precedence (REQ-6, AC-2, AC-3)', () => {
  it('adds BA → PM → ENGINEERING_LEAD edges to the CEO dependsOn, keeping the CEO’s own', () => {
    const merged = mergePlanningPrecedence([
      delegation('plan', 'ENGINEERING_LEAD'),
      delegation('backlog', 'PRODUCT_MANAGER'),
      delegation('req', 'BUSINESS_ANALYST'),
      delegation('ui', 'FRONTEND', ['plan']),
    ]);
    expect(Object.fromEntries(merged.map((d) => [d.key, d.dependsOn]))).toEqual({
      plan: ['req', 'backlog'],
      backlog: ['req'],
      req: [],
      ui: ['plan'],
    });
  });

  it('accepts a plan listed out of order and rejects cycles, duplicate planning roles and missing upstream roles', () => {
    const issues = (delegations: ReturnType<typeof delegation>[]) =>
      findOutputAcceptanceIssues('ceo.delegation', { summary: 's', delegations }, {});
    expect(issues([delegation('plan', 'ENGINEERING_LEAD'), delegation('backlog', 'PRODUCT_MANAGER'), delegation('req', 'BUSINESS_ANALYST')])).toEqual([]);
    expect(issues([delegation('req', 'BUSINESS_ANALYST', ['backlog']), delegation('backlog', 'PRODUCT_MANAGER')]).join(' ')).toMatch(/cycle/);
    expect(issues([delegation('a', 'PRODUCT_MANAGER'), delegation('b', 'PRODUCT_MANAGER'), delegation('r', 'BUSINESS_ANALYST')]).join(' ')).toMatch(
      /at most one PRODUCT_MANAGER/,
    );
    expect(issues([delegation('backlog', 'PRODUCT_MANAGER')]).join(' ')).toMatch(/PRODUCT_MANAGER delegation needs a BUSINESS_ANALYST/);
    expect(issues([delegation('plan', 'ENGINEERING_LEAD')]).join(' ')).toMatch(/ENGINEERING_LEAD delegation needs a BUSINESS_ANALYST/);
    expect(issues([])).toEqual([]);
  });
});

describe('cross-artifact references (REQ-5, A-7)', () => {
  it('indexes stable ids per artifact and narrows the ids each role may cite', () => {
    expect(artifactStableIds('business_analyst.requirements', ba)).toEqual(['US-1', 'FR-1', 'NFR-1']);
    expect(artifactStableIds('product_manager.backlog', backlog)).toEqual(['EP-1', 'ST-1', 'ST-2']);
    const inputs = [
      { kind: 'requirements' as const, ids: ['US-1', 'FR-1', 'NFR-1'] },
      { kind: 'backlog' as const, ids: ['EP-1', 'ST-1'] },
    ];
    expect(allowedReferenceIds('PRODUCT_MANAGER', inputs)).toEqual(['US-1', 'FR-1', 'NFR-1']);
    expect(allowedReferenceIds('ENGINEERING_LEAD', inputs)).toEqual(['US-1', 'FR-1', 'NFR-1', 'ST-1']);
    expect(allowedReferenceIds('BUSINESS_ANALYST', inputs)).toEqual([]);
  });

  it('names every unknown id the PM and the Eng Lead cite', () => {
    const referenceIds = ['US-1', 'FR-1', 'NFR-1'];
    expect(findOutputAcceptanceIssues('product_manager.backlog', backlog, { referenceIds })).toEqual([]);
    const fabricated = { ...backlog, epics: [{ ...backlog.epics[0]!, stories: [story('ST-1', ['FR-99'])] }], releasePlan: [] };
    expect(findOutputAcceptanceIssues('product_manager.backlog', fabricated, { referenceIds })).toEqual([
      'epics.0.stories.0.requirementIds: Unknown requirement id "FR-99" (not in the input requirements).',
    ]);
    expect(findOutputAcceptanceIssues('engineering_lead.technical_plan', plan, { referenceIds: ['US-1', 'FR-1', 'ST-1'] })).toEqual([]);
    expect(findOutputAcceptanceIssues('engineering_lead.technical_plan', plan, { referenceIds: ['US-1', 'FR-1'] })).toEqual([
      'engineeringTasks.0.traceIds: Unknown trace id "ST-1" (not in the input artifacts).',
    ]);
    // No reference context: fail closed (S2).
    for (const [id, output] of [['product_manager.backlog', backlog], ['engineering_lead.technical_plan', plan]] as const) {
      expect(findOutputAcceptanceIssues(id, output, {})).toEqual([expect.stringMatching(/were not supplied/)]);
    }
  });
});
