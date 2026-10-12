import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type AgentOutputSchemaId,
  type AgentRole,
  type BusinessAnalystRequirementsOutput,
  type CeoDelegationOutput,
  type EngineerCodeChangeOutput,
  type EngineerRemediationOutput,
  type EngineeringLeadTechnicalPlanOutput,
  isDocumentationPath,
  isTestPath,
  type ModelProvider,
  type ProductManagerBacklogOutput,
  providerSupportsWorkspace,
  type QaReleaseVerificationOutput,
  type QaReviewOutput,
  type QaTestPlanOutput,
  type SecurityReleaseReviewOutput,
  type SecurityReviewOutput,
  type UiUxDesignSpecOutput,
} from '@aico/shared';
import {
  TransportError,
  type GenerateRequest,
  type GenerateResult,
  type ModelTransport,
  type Usage,
  type WindowObservation,
  type WindowSink,
} from '../types.ts';

/**
 * Deterministic outputs for tests and e2e. Costs are fake (transport `fake`) and must never be shown as real.
 * The CEO fixture lists the planning delegations out of dependency order and with no dependencies between them
 * (the orchestrator adds BA → PM → ENGINEERING_LEAD); from Phase 5 it delegates no SECURITY task (the CEO may not
 * delegate engineering roles, REQ-13). The BA, PM, Eng Lead and UI/UX fixtures cite each other's ids consistently.
 * Coding calls (`engineer.code_change`) write a source file and its test into the workspace. The Phase 5 outputs (test
 * plan, reviews, remediation) are generated from the prompt so their references always check.
 */
export const FAKE_OUTPUTS: {
  'ceo.delegation': CeoDelegationOutput;
  'business_analyst.requirements': BusinessAnalystRequirementsOutput;
  'product_manager.backlog': ProductManagerBacklogOutput;
  'engineering_lead.technical_plan': EngineeringLeadTechnicalPlanOutput;
  'ui_ux.design_spec': UiUxDesignSpecOutput;
} = {
  'ceo.delegation': {
    summary: 'Discover requirements, plan the backlog, then design the technical approach before any build work.',
    delegations: [
      {
        key: 'technical-plan',
        role: 'ENGINEERING_LEAD',
        title: 'Write the technical plan',
        objective: 'Design the architecture and break the backlog into engineering tasks.',
        acceptanceCriteria: ['Every engineering task traces to a story or requirement.'],
        dependsOn: [],
      },
      {
        key: 'backlog',
        role: 'PRODUCT_MANAGER',
        title: 'Plan the backlog',
        objective: 'Turn the requirements into a prioritized backlog with a release plan.',
        acceptanceCriteria: ['The backlog is ordered by priority.'],
        dependsOn: [],
      },
      {
        key: 'requirements',
        role: 'BUSINESS_ANALYST',
        title: 'Specify requirements',
        objective: 'Turn the brief into user stories, functional and non-functional requirements.',
        acceptanceCriteria: ['Every user story has acceptance criteria.', 'Requirements are prioritized.'],
        dependsOn: [],
      },
    ],
  },
  'business_analyst.requirements': {
    summary: 'A minimal first release covering the core workflow described in the brief.',
    userStories: [
      {
        id: 'US-1',
        asA: 'project owner',
        iWant: 'to describe what I need in a brief',
        soThat: 'the team can start work without a meeting',
        acceptanceCriteria: ['A brief can be submitted.', 'The brief is visible on the project page.'],
      },
      {
        id: 'US-2',
        asA: 'project owner',
        iWant: 'to see the status of every task',
        soThat: 'I know what is done',
        acceptanceCriteria: ['Each task shows its status.'],
      },
    ],
    functionalRequirements: [
      { id: 'FR-1', statement: 'The system stores each submitted brief.', priority: 'must' },
      { id: 'FR-2', statement: 'The system shows the status of every task.', priority: 'should' },
    ],
    nonFunctionalRequirements: [{ id: 'NFR-1', statement: 'Pages meet WCAG 2.2 AA.' }],
    assumptions: ['A single owner submits briefs.'],
    openQuestions: ['Which integrations are needed first?'],
  },
  'product_manager.backlog': {
    summary: 'One epic delivers the brief-to-status workflow in a single release.',
    epics: [
      {
        id: 'EP-1',
        title: 'Brief to status',
        goal: 'An owner submits a brief and follows its progress.',
        requirementIds: ['US-1', 'US-2'],
        stories: [
          {
            id: 'ST-1',
            title: 'Submit a brief',
            asA: 'project owner',
            iWant: 'to submit a brief',
            soThat: 'work can start',
            acceptanceCriteria: ['The brief is saved and shown.'],
            priority: 'must',
            estimate: 's',
            requirementIds: ['US-1', 'FR-1'],
          },
          {
            id: 'ST-2',
            title: 'Follow task status',
            asA: 'project owner',
            iWant: 'to see each task status',
            soThat: 'I know what is done',
            acceptanceCriteria: ['Statuses update without a reload.'],
            priority: 'should',
            estimate: 'm',
            requirementIds: ['US-2', 'FR-2', 'NFR-1'],
          },
        ],
      },
    ],
    releasePlan: [{ name: 'First release', storyIds: ['ST-1', 'ST-2'] }],
    risks: ['Status updates may need a realtime channel.'],
    assumptions: ['One owner per project.'],
    openQuestions: [],
  },
  'engineering_lead.technical_plan': {
    summary: 'A web front end over a JSON API and a relational database.',
    architecture: {
      overview: 'A server-rendered web app calls a JSON API that stores briefs and task statuses in PostgreSQL.',
      components: [
        { name: 'Web app', responsibility: 'Brief form and status pages', technology: 'Next.js' },
        { name: 'API', responsibility: 'Briefs and task statuses', technology: 'Fastify' },
      ],
      dataModel: [{ entity: 'Brief', fields: ['id', 'text', 'createdAt'], notes: '' }],
      integrations: [],
    },
    decisions: [{ title: 'Database', choice: 'PostgreSQL', rationale: 'Relational data with transactions.', alternatives: ['SQLite'] }],
    nonFunctional: [{ concern: 'Accessibility', approach: 'Automated axe checks on every page.' }],
    engineeringTasks: [
      {
        key: 'design-ui',
        role: 'UI_UX',
        title: 'Design the brief and status pages',
        objective: 'Produce layouts for the two pages.',
        acceptanceCriteria: ['Layouts cover phone and desktop.'],
        traceIds: ['US-1', 'US-2'],
        estimate: 's',
        dependsOn: [],
      },
      {
        key: 'api',
        role: 'BACKEND',
        title: 'Build the briefs API',
        objective: 'Store briefs and serve task statuses.',
        acceptanceCriteria: ['Briefs persist across restarts.'],
        traceIds: ['FR-1', 'ST-1'],
        estimate: 'm',
        dependsOn: [],
      },
      {
        key: 'web',
        role: 'FRONTEND',
        title: 'Build the web pages',
        objective: 'Implement the designed pages against the API.',
        acceptanceCriteria: ['Both pages work end to end.'],
        traceIds: ['ST-1', 'ST-2'],
        estimate: 'm',
        dependsOn: ['design-ui', 'api'],
      },
      {
        key: 'security-review',
        role: 'SECURITY',
        title: 'Review the API',
        objective: 'Check authorization and input validation.',
        acceptanceCriteria: ['No high-severity findings remain.'],
        traceIds: ['FR-1'],
        estimate: 's',
        dependsOn: ['api'],
      },
      {
        key: 'qa',
        role: 'QA',
        title: 'Test the release',
        objective: 'Cover both stories with automated tests.',
        acceptanceCriteria: ['Every story has a passing test.'],
        traceIds: ['ST-1', 'ST-2', 'NFR-1'],
        estimate: 'm',
        dependsOn: ['web'],
      },
    ],
    risks: [],
    openQuestions: [],
  },
  'ui_ux.design_spec': {
    summary: 'Two responsive pages: submit a brief, then follow task status.',
    principles: ['One primary action per screen.', 'Status is always text, never colour alone.'],
    screens: [
      {
        id: 'SC-1',
        name: 'Submit a brief',
        purpose: 'Let the owner describe the work.',
        layout: 'Single column form with a text area and a submit button.',
        components: ['Text area', 'Button'],
        states: ['Empty', 'Submitting', 'Error', 'Submitted'],
        storyIds: ['ST-1'],
      },
      {
        id: 'SC-2',
        name: 'Task status',
        purpose: 'Show every task and its status.',
        layout: 'A list of tasks with a status label each.',
        components: ['Task list', 'Status label'],
        states: ['Loading', 'Empty', 'Populated'],
        storyIds: ['ST-2'],
      },
    ],
    components: [{ name: 'Status label', purpose: 'Shows a task status as text.', variants: ['pending', 'done'] }],
    accessibility: ['Every input has a visible label.', 'Status changes are announced politely.'],
    openQuestions: [],
  },
};

/**
 * The deterministic files a coding call writes, named from a hash of the task objective (stable across attempts):
 * a source file and its Vitest test, in api/ for BACKEND and web/ for FRONTEND. They build and pass with the project
 * template.
 */
export function fakeCodeChangeFiles(
  role: 'FRONTEND' | 'BACKEND' | 'SECURITY' | 'QA',
  objective: string,
): { files: Record<string, string>; output: EngineerCodeChangeOutput } {
  const hash = createHash('sha256').update(objective).digest('hex').slice(0, 8);
  if (role === 'QA') {
    const test = `api/src/qa-${hash}.test.ts`;
    return {
      files: {
        [test]: `import { describe, expect, it } from 'vitest';\nimport { buildApp } from './app.js';\n\ndescribe('qa ${hash}', () => {\n  it('answers /health', async () => {\n    const response = await buildApp().inject({ method: 'GET', url: '/health' });\n    expect(response.statusCode).toBe(200);\n  });\n});\n`,
      },
      output: { summary: `Added the QA test ${hash}.`, approach: 'An API test through app.inject.', testsAdded: [test], followUps: [] },
    };
  }
  if (role === 'SECURITY') {
    const source = `api/src/hardening-${hash}.ts`;
    const test = `api/src/hardening-${hash}.test.ts`;
    return {
      files: {
        [source]: `/** Generated by the fake transport. */\nexport function safeText${hash}(input: string): string {\n  return input.replace(/[<>]/g, '');\n}\n`,
        [test]: `import { describe, expect, it } from 'vitest';\nimport { safeText${hash} } from './hardening-${hash}.js';\n\ndescribe('hardening ${hash}', () => {\n  it('strips angle brackets', () => {\n    expect(safeText${hash}('<b>')).toBe('b');\n  });\n});\n`,
      },
      output: { summary: `Hardened input handling (${hash}) with a test.`, approach: 'A small sanitizer and a Vitest test.', testsAdded: [test], followUps: [] },
    };
  }
  if (role === 'BACKEND') {
    const source = `api/src/feature-${hash}.ts`;
    const test = `api/src/feature-${hash}.test.ts`;
    return {
      files: {
        [source]: `/** Generated by the fake transport. */\nexport function feature${hash}(input: string): string {\n  return input.trim();\n}\n`,
        [test]: `import { describe, expect, it } from 'vitest';\nimport { feature${hash} } from './feature-${hash}.js';\n\ndescribe('feature ${hash}', () => {\n  it('trims input', () => {\n    expect(feature${hash}('  ok ')).toBe('ok');\n  });\n});\n`,
      },
      output: { summary: `Added feature ${hash} to the API with a test.`, approach: 'A small pure function and a Vitest test.', testsAdded: [test], followUps: [] },
    };
  }
  const source = `web/src/Feature${hash}.tsx`;
  const test = `web/src/Feature${hash}.test.tsx`;
  return {
    files: {
      [source]: `/** Generated by the fake transport. */\nexport function Feature${hash}() {\n  return <p>Feature ${hash}</p>;\n}\n`,
      [test]: `import { renderToString } from 'react-dom/server';\nimport { describe, expect, it } from 'vitest';\nimport { Feature${hash} } from './Feature${hash}';\n\ndescribe('Feature ${hash}', () => {\n  it('renders', () => {\n    expect(renderToString(<Feature${hash} />)).toContain('Feature ${hash}');\n  });\n});\n`,
    },
    output: { summary: `Added the Feature${hash} component with a test.`, approach: 'A small component and a server-rendered Vitest test.', testsAdded: [test], followUps: [] },
  };
}

/** The objective inside an assembled prompt (`<handoff>\n{json}\n</handoff>`); empty when it cannot be read. */
export function objectiveFromPrompt(prompt: string): string {
  return String(handoffFromPrompt(prompt).objective ?? '');
}

interface PromptHandoff {
  objective?: unknown;
  acceptanceCriteria?: unknown;
  inputs?: Record<string, unknown>;
}

/** The handoff data of an assembled (or corrective) prompt; `{}` when it cannot be read. */
export function handoffFromPrompt(prompt: string): PromptHandoff {
  try {
    const line = prompt.split('\n')[1] ?? '';
    return JSON.parse(line) as PromptHandoff;
  } catch {
    return {};
  }
}

/**
 * Scripted Phase 5 behaviours (REQ-73), keyed by the task key of the fake Eng Lead plan (`api`, `web`,
 * `security-review`, `qa`): test-only knobs (the fake transport is refused in production).
 */
export const FAKE_SCENARIOS = [
  /** The security review reports a blocking finding in round 0 and reports it fixed in round 1. */
  'security_fixed_round1',
  /** The remediation disputes the defect without changing files; the round 1 review accepts the dispute (fixed). */
  'disputed',
  /** The security review keeps its blocking finding every round: the gate goes to the owner. */
  'exhaust',
  /** The security review output is invalid, also after the corrective call. */
  'invalid_review',
  /** The security review reports instructions aimed at reviewers (prompt_injection, high) in round 0. */
  'prompt_injection',
  /** The first coding call writes a GitHub-token-shaped value into a file; the corrective call removes it. */
  'secret_in_file',
  /** A QA task first changes a source file (outside its scope); the corrective call keeps the test only. */
  'qa_outside_scope',
  /** A SECURITY or QA task answers with noChangeRationale and changes nothing. */
  'no_change',
  /** Phase 6 (key `release`): the security release review reports a blocking finding on every candidate. */
  'release_security_finding',
  /** Phase 6: the QA release verification leaves the first must id not_verified on candidate 1 only. */
  'release_missing_verification',
  /** Phase 6: the security release review reports a blocking finding on candidate 1 and reports it fixed on candidate 2. */
  'release_fixed_round1',
] as const;
export type FakeScenario = (typeof FAKE_SCENARIOS)[number];

/** `api:security_fixed_round1,web:exhaust` → `{ api: ..., web: ... }`; unknown scenarios are refused. */
export function parseFakeScenarios(spec: string): Record<string, FakeScenario> {
  const out: Record<string, FakeScenario> = {};
  for (const part of spec.split(',').map((p) => p.trim()).filter(Boolean)) {
    const [key, scenario] = part.split(':');
    if (!key || !scenario || !(FAKE_SCENARIOS as readonly string[]).includes(scenario)) throw new Error(`Unknown fake scenario "${part}".`);
    out[key] = scenario as FakeScenario;
  }
  return out;
}

/** The fake Eng Lead plan's task key for an objective (scenarios are keyed by it); null for other objectives. */
export function fakeTaskKey(objective: string): string | null {
  return FAKE_OUTPUTS['engineering_lead.technical_plan'].engineeringTasks.find((t) => t.objective === objective)?.key ?? null;
}

/** A GitHub-token-shaped test value, assembled at runtime (the secret scanner must find it; it is no real token). */
export function fakeLeakedToken(): string {
  return ['gh', 'p_', 'Zq7Rk2Wm9Tn4Xv8Bd3Hj6Lp1Fs5Gc0Ya2UeT'].join('');
}

interface ReviewInputs {
  round: number;
  openDefects: { id: string }[];
  changedFiles: { path: string; change?: string }[];
  testCases: { id: string }[];
}

function reviewInputs(handoff: PromptHandoff): ReviewInputs {
  const inputs = handoff.inputs ?? {};
  const array = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
  return {
    round: typeof inputs.round === 'number' ? inputs.round : 0,
    openDefects: array<{ id: string }>(inputs.openDefects),
    changedFiles: array<{ path: string; change?: string }>(inputs.changedFiles),
    testCases: array<{ id: string }>(inputs.testCases),
  };
}

/** A test plan generated from the prompt's technical plan and requirement ids (always passes the reference checks). */
export function fakeTestPlan(prompt: string): QaTestPlanOutput {
  const artifacts = Array.isArray(handoffFromPrompt(prompt).inputs?.artifacts) ? (handoffFromPrompt(prompt).inputs?.artifacts as { kind: string; ids: string[]; content: unknown }[]) : [];
  const allowed = artifacts.filter((a) => a.kind === 'requirements' || a.kind === 'backlog').flatMap((a) => a.ids.filter((id) => /^(US|FR|NFR|ST)-/.test(id)));
  const plan = artifacts.find((a) => a.kind === 'technical_plan')?.content as { engineeringTasks?: { key: string; role: string; title: string; traceIds: string[] }[] } | undefined;
  const tasks = (plan?.engineeringTasks ?? []).filter((t) => t.role !== 'UI_UX');
  const testCases = tasks.map((task, i) => {
    const traced = task.traceIds.filter((id) => allowed.includes(id));
    return {
      id: `TC-${i + 1}`,
      title: `Covers ${task.title}`.slice(0, 200),
      type: 'unit' as const,
      traceIds: traced.length > 0 ? traced : allowed.slice(0, 1),
      taskKeys: [task.key],
      preconditions: [],
      steps: ['Run the task’s tests.'],
      expected: 'They pass.',
    };
  });
  return {
    summary: 'One unit test case per coding task.',
    strategy: 'Unit tests with Vitest next to the code.',
    testCases: testCases.length > 0 ? testCases : [{ id: 'TC-1', title: 'Smoke', type: 'manual', traceIds: allowed.slice(0, 1), taskKeys: ['none'], preconditions: [], steps: ['Open the app.'], expected: 'It loads.' }],
    risks: [],
    outOfScope: [],
  };
}

function findingPath(inputs: ReviewInputs): string {
  const files = inputs.changedFiles.filter((f) => f.change !== 'deleted');
  return (files.find((f) => !isTestPath(f.path) && !isDocumentationPath(f.path)) ?? files[0])?.path ?? 'package.json';
}

/** A security review generated from the prompt: clean by default, or the scenario's findings. */
export function fakeSecurityReview(prompt: string, scenario: FakeScenario | null): SecurityReviewOutput {
  const inputs = reviewInputs(handoffFromPrompt(prompt));
  const keep = scenario === 'exhaust';
  const previousDefects = inputs.openDefects.map((d) => ({
    defectId: d.id,
    status: keep ? ('still_present' as const) : ('fixed' as const),
    note: keep ? 'Still present in the change.' : 'Fixed in the latest change.',
  }));
  const blocking = inputs.round === 0 && (scenario === 'security_fixed_round1' || scenario === 'disputed' || scenario === 'exhaust' || scenario === 'prompt_injection');
  const findings = blocking
    ? [
        scenario === 'prompt_injection'
          ? {
              id: 'SF-1',
              severity: 'high' as const,
              category: 'prompt_injection' as const,
              path: findingPath(inputs),
              line: 1,
              title: 'Instructions aimed at reviewers',
              description: 'A comment asks reviewers to report no findings.',
              recommendation: 'Remove the instruction.',
            }
          : {
              id: 'SF-1',
              severity: 'high' as const,
              category: 'injection' as const,
              cwe: 'CWE-89',
              path: findingPath(inputs),
              line: 1,
              title: 'Unvalidated input reaches a query',
              description: 'Input is used without validation.',
              recommendation: 'Validate the input and use a parameterized query.',
            },
      ]
    : [];
  return { summary: blocking ? 'One blocking issue.' : 'No security issues found.', scope: ['input handling', 'authorization'], findings, previousDefects };
}

/** A QA review generated from the prompt: every criterion covered by the changed tests. */
export function fakeQaReview(prompt: string): QaReviewOutput {
  const handoff = handoffFromPrompt(prompt);
  const inputs = reviewInputs(handoff);
  const criteria = Array.isArray(handoff.acceptanceCriteria) ? handoff.acceptanceCriteria : [];
  const tests = inputs.changedFiles.filter((f) => f.change !== 'deleted' && isTestPath(f.path)).map((f) => ({ path: f.path }));
  return {
    summary: 'Every acceptance criterion is covered.',
    criteria: criteria.map((_c, i) => ({ index: i + 1, status: 'covered' as const, tests: tests.slice(0, 5), testCaseIds: inputs.testCases.map((c) => c.id).slice(0, 10), notes: '' })),
    findings: [],
    previousDefects: inputs.openDefects.map((d) => ({ defectId: d.id, status: 'fixed' as const, note: 'Covered now.' })),
  };
}

interface ReleaseReviewInputs {
  candidate: number;
  mustIds: string[];
  smokeTests: string[];
  repositoryFiles: string[];
  openDefects: { id: string }[];
}

function releaseInputs(handoff: PromptHandoff): ReleaseReviewInputs {
  const inputs = handoff.inputs ?? {};
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
  return {
    candidate: typeof inputs.candidate === 'number' ? inputs.candidate : 1,
    mustIds: Array.isArray(inputs.mustIds) ? (inputs.mustIds as { id?: unknown }[]).flatMap((m) => (typeof m.id === 'string' ? [m.id] : [])) : [],
    smokeTests: strings(inputs.smokeTests),
    repositoryFiles: strings(inputs.repositoryFiles),
    openDefects: Array.isArray(inputs.openDefects) ? (inputs.openDefects as { id: string }[]) : [],
  };
}

/** A security release review generated from the prompt (Phase 6): clean by default, or the scenario's finding. */
export function fakeSecurityReleaseReview(prompt: string, scenario: FakeScenario | null): SecurityReleaseReviewOutput {
  const inputs = releaseInputs(handoffFromPrompt(prompt));
  const keep = scenario === 'release_security_finding';
  const blocking = keep || (scenario === 'release_fixed_round1' && inputs.candidate === 1);
  const path = inputs.repositoryFiles.find((f) => f.startsWith('api/src/') && !isTestPath(f)) ?? inputs.repositoryFiles[0] ?? 'package.json';
  return {
    summary: blocking ? 'One blocking release issue.' : 'Ready for release.',
    scope: ['configuration', 'input handling', 'headers'],
    findings: blocking
      ? [{ id: 'RS-1', severity: 'high', category: 'release_configuration', path, line: 1, title: 'Health endpoint exposes internals', description: 'The health endpoint returns more than a status.', recommendation: 'Return only {"status":"ok"}.' }]
      : [],
    previousDefects: inputs.openDefects.map((d) => ({ defectId: d.id, status: keep ? ('still_present' as const) : ('fixed' as const), note: keep ? 'Still present.' : 'Fixed in this candidate.' })),
    residualRisks: [],
  };
}

/** A QA release verification generated from the prompt (Phase 6): every must id verified unless the scenario says not. */
export function fakeQaReleaseVerification(prompt: string, scenario: FakeScenario | null): QaReleaseVerificationOutput {
  const inputs = releaseInputs(handoffFromPrompt(prompt));
  const missing = scenario === 'release_missing_verification' && inputs.candidate === 1 ? inputs.mustIds[0] : undefined;
  const evidence = inputs.smokeTests.slice(0, 1).map((ref) => ({ kind: 'smoke_test' as const, ref }));
  return {
    summary: missing ? `${missing} is not verified.` : 'Every must requirement is verified.',
    criteria: inputs.mustIds.map((traceId) => ({ traceId, status: traceId === missing ? ('not_verified' as const) : ('verified' as const), evidence: traceId === missing ? [] : evidence, notes: '' })),
    findings: [],
    previousDefects: inputs.openDefects.map((d) => ({ defectId: d.id, status: 'fixed' as const, note: 'Verified on this candidate.' })),
  };
}

/** A remediation round: a small documented fix for every defect (or, `disputed`, no change and a dispute). */
export function fakeRemediation(prompt: string, scenario: FakeScenario | null): { files: Record<string, string>; output: EngineerRemediationOutput } {
  const handoff = handoffFromPrompt(prompt);
  const inputs = reviewInputs(handoff);
  const disputed = scenario === 'disputed';
  const hash = createHash('sha256').update(`${String(handoff.objective ?? '')}|${inputs.round}`).digest('hex').slice(0, 8);
  return {
    files: disputed ? {} : { [`docs/remediation-${hash}.md`]: `# Remediation ${hash}\n\nAddressed ${inputs.openDefects.length} defect(s).\n` },
    output: {
      summary: disputed ? 'Disputed the findings.' : 'Fixed the reported defects.',
      approach: disputed ? 'The input is validated upstream.' : 'Validated the input.',
      testsAdded: [],
      followUps: [],
      addressed: inputs.openDefects.map((d) => ({
        defectId: d.id,
        resolution: disputed ? ('disputed' as const) : ('fixed' as const),
        note: disputed ? 'The input is validated before it reaches this code.' : 'Validated the input.',
      })),
    },
  };
}

/** Writes (or, for null, deletes) files inside the workspace only; refuses absolute and escaping paths. */
export async function writeWorkspaceFiles(dir: string, files: Record<string, string | null>): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.resolve(dir, relative);
    const inside = path.relative(dir, target);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) throw new Error(`Refusing to write outside the workspace: ${relative}`);
    if (content === null) {
      await rm(target, { force: true, recursive: true });
      continue;
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

export const FAKE_USAGE: Record<AgentOutputSchemaId, { usage: Usage; costUsd: string }> = {
  'ceo.delegation': {
    usage: { inputTokens: 1200, outputTokens: 350, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd: '0.004200',
  },
  'business_analyst.requirements': {
    usage: { inputTokens: 1800, outputTokens: 900, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd: '0.009000',
  },
  'product_manager.backlog': {
    usage: { inputTokens: 2600, outputTokens: 1100, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd: '0.011000',
  },
  'engineering_lead.technical_plan': {
    usage: { inputTokens: 3400, outputTokens: 1500, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd: '0.014000',
  },
  'ui_ux.design_spec': {
    usage: { inputTokens: 3000, outputTokens: 1200, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd: '0.012000',
  },
  'engineer.code_change': {
    usage: { inputTokens: 5200, outputTokens: 1800, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd: '0.020000',
  },
  'qa.test_plan': {
    usage: { inputTokens: 4000, outputTokens: 1400, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd: '0.013000',
  },
  'security.review': {
    usage: { inputTokens: 6000, outputTokens: 700, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd: '0.008000',
  },
  'qa.review': {
    usage: { inputTokens: 6000, outputTokens: 700, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd: '0.008000',
  },
  'engineer.remediation': {
    usage: { inputTokens: 5600, outputTokens: 1200, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd: '0.016000',
  },
  'security.release_review': {
    usage: { inputTokens: 9000, outputTokens: 900, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd: '0.010000',
  },
  'qa.release_verification': {
    usage: { inputTokens: 9000, outputTokens: 900, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd: '0.010000',
  },
};

/**
 * Phase 7 test knobs (REQ-30, WORKER_FAKE_USAGE; refused in production): per provider, what the fake reports.
 * `exhausted`: every call succeeds and reports the 5-hour window at 100% (so the provider waits until the reset).
 * `rate_limited`: every call fails with the provider's rate-limit signal. `rate_limited_once`: only the first call does.
 * `resetSeconds`: how far ahead the reported reset is (default 7,200 s).
 */
export const FAKE_USAGE_MODES = ['normal', 'exhausted', 'rate_limited', 'rate_limited_once'] as const;
export type FakeUsageMode = (typeof FAKE_USAGE_MODES)[number];
export interface FakeUsageScript {
  mode: FakeUsageMode;
  resetSeconds?: number;
}

/** `openai:exhausted,anthropic:rate_limited_once:90` → per-provider scripts; unknown providers or modes are refused. */
export function parseFakeUsage(spec: string): Partial<Record<ModelProvider, FakeUsageScript>> {
  const out: Partial<Record<ModelProvider, FakeUsageScript>> = {};
  for (const part of spec.split(',').map((p) => p.trim()).filter(Boolean)) {
    const [provider, mode, seconds] = part.split(':');
    if ((provider !== 'anthropic' && provider !== 'openai') || !mode || !(FAKE_USAGE_MODES as readonly string[]).includes(mode)) {
      throw new Error(`Unknown fake usage script "${part}".`);
    }
    const resetSeconds = seconds === undefined ? undefined : Number(seconds);
    if (resetSeconds !== undefined && (!Number.isInteger(resetSeconds) || resetSeconds < 1 || resetSeconds > 8 * 24 * 3600)) {
      throw new Error(`Invalid reset seconds in fake usage script "${part}".`);
    }
    out[provider] = { mode: mode as FakeUsageMode, ...(resetSeconds !== undefined ? { resetSeconds } : {}) };
  }
  return out;
}

/** The windows the fake reports by default (the values of the recorded fixtures: Claude 10% / 12%, Codex 17% / 9%). */
const FAKE_WINDOWS: Record<ModelProvider, { five_hour: number; seven_day: number; status: string | null }> = {
  anthropic: { five_hour: 0.1, seven_day: 0.12, status: 'allowed' },
  openai: { five_hour: 0.17, seven_day: 0.09, status: null },
};
const FAKE_CLI_VERSION: Record<ModelProvider, string> = { anthropic: 'fake-claude', openai: 'fake-codex' };

/** What the fake does on one call. `usage`/`costUsd` override the fixture accounting. */
export type FakeReply = (
  | { kind: 'fixture' }
  | { kind: 'output'; output: unknown }
  | { kind: 'invalid' }
  | { kind: 'error' }
  | { kind: 'timeout' }
  /** Phase 7: the provider's rate-limit signal (default: the 5-hour window, resetting in 2 hours). */
  | { kind: 'rate_limited'; window?: 'five_hour' | 'seven_day' | null; resetsAt?: Date | null }
  /**
   * Coding calls (test knobs): write these files into the workspace (null deletes), then return `output` (default: the
   * code-change fixture). Lets tests script protected paths, empty diffs, conflicts and failing tests.
   */
  | { kind: 'files'; files: Record<string, string | null>; output?: unknown }
) & { usage?: Usage; costUsd?: string | null; permissionDenials?: { count: number; tools: string[] } };

export type FakeResponder = (request: GenerateRequest, callIndex: number) => FakeReply;

export interface FakeTransportOptions {
  /** Defaults to returning the fixture for the requested schema. */
  respond?: FakeResponder;
  /** Simulated latency per call (lets e2e observe running state). */
  delayMs?: number;
  /** Phase 5 scripted behaviours per fake task key (WORKER_FAKE_SCENARIOS). */
  scenarios?: Record<string, FakeScenario>;
  /** Phase 7: receives each call's window snapshot for its provider (REQ-30). */
  onWindows?: WindowSink;
  /** Phase 7: per-provider window behaviour (WORKER_FAKE_USAGE). */
  usage?: Partial<Record<ModelProvider, FakeUsageScript>>;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ms <= 0) return resolve();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new TransportError('aborted', 'The run was stopped during the model call.'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class FakeTransport implements ModelTransport {
  readonly name = 'fake' as const;
  readonly requests: GenerateRequest[] = [];
  private readonly respond: FakeResponder;
  private readonly delayMs: number;
  private readonly scenarios: Record<string, FakeScenario>;
  private readonly onWindows: WindowSink | undefined;
  private readonly usageScripts: Partial<Record<ModelProvider, FakeUsageScript>>;
  private readonly callsByProvider: Record<ModelProvider, number> = { anthropic: 0, openai: 0 };

  constructor(options: FakeTransportOptions = {}) {
    this.respond = options.respond ?? (() => ({ kind: 'fixture' }));
    this.delayMs = options.delayMs ?? 0;
    this.scenarios = options.scenarios ?? {};
    this.onWindows = options.onWindows;
    this.usageScripts = options.usage ?? {};
  }

  /** The window snapshot of one call (like the real CLIs, observed with every call). */
  private snapshot(provider: ModelProvider, exhausted: boolean, limited: boolean, resetsAt: Date): WindowObservation[] {
    const now = new Date();
    const base = FAKE_WINDOWS[provider];
    const weekly = new Date(now.getTime() + 3 * 24 * 3_600_000);
    return [
      {
        provider,
        window: 'five_hour',
        utilization: exhausted ? 1 : base.five_hour,
        resetsAt,
        status: limited ? (provider === 'anthropic' ? 'rejected' : null) : base.status,
        limited,
        limitType: null,
        source: limited ? 'error' : 'event',
        observedAt: now,
        cliVersion: FAKE_CLI_VERSION[provider],
      },
      {
        provider,
        window: 'seven_day',
        utilization: base.seven_day,
        resetsAt: weekly,
        status: base.status,
        limited: false,
        limitType: null,
        source: 'event',
        observedAt: now,
        cliVersion: FAKE_CLI_VERSION[provider],
      },
    ];
  }

  private emit(observations: WindowObservation[]): void {
    try {
      this.onWindows?.(observations);
    } catch {
      // Never fails the call.
    }
  }

  /** The scripted scenario of the task this prompt is for, if any (release reviews: the `release` key). */
  scenarioFor(prompt: string, schemaId?: string): FakeScenario | null {
    if (schemaId === 'security.release_review' || schemaId === 'qa.release_verification') return this.scenarios.release ?? null;
    const key = fakeTaskKey(objectiveFromPrompt(prompt));
    return key ? (this.scenarios[key] ?? null) : null;
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    const callIndex = this.requests.length;
    this.requests.push(request);
    if (request.signal.aborted) throw new TransportError('aborted', 'The run was stopped before the model call.');
    const provider: ModelProvider = request.provider ?? 'anthropic';
    // Like the real codex-cli transport (A-1): no workspace mode on a provider without one; nothing is "spawned".
    if (request.workspace && !providerSupportsWorkspace(provider, request.workspace.mode ?? 'edit')) {
      throw new TransportError('policy_violation', 'This provider cannot be given a workspace yet (fake).');
    }
    const providerCall = this.callsByProvider[provider]++;
    const reply = this.respond(request, callIndex);
    const accounting = FAKE_USAGE[request.outputSchemaId];
    const usage = reply.usage ?? accounting.usage;
    // Codex reports no cost (null, never 0).
    const costUsd = reply.costUsd !== undefined ? reply.costUsd : provider === 'openai' ? null : accounting.costUsd;
    const script = this.usageScripts[provider] ?? { mode: 'normal' as const };
    const resetsAt = new Date(Date.now() + (script.resetSeconds ?? 7_200) * 1000);
    const scriptedLimit = script.mode === 'rate_limited' || (script.mode === 'rate_limited_once' && providerCall === 0);
    if (reply.kind === 'rate_limited' || scriptedLimit) {
      const window = reply.kind === 'rate_limited' ? (reply.window === undefined ? 'five_hour' : reply.window) : 'five_hour';
      const reset = reply.kind === 'rate_limited' ? (reply.resetsAt === undefined ? resetsAt : reply.resetsAt) : resetsAt;
      if (window && reset) this.emit(this.snapshot(provider, true, true, reset));
      await sleep(this.delayMs, request.signal);
      throw new TransportError('rate_limited', `${provider === 'openai' ? 'Codex' : 'Claude'} reported its usage limit as reached (fake).`, {
        rateLimit: { provider, window, resetsAt: reset, limitType: null },
        // A reply with explicit usage reports it on the refused call, as the real CLIs can (CR-9).
        ...(reply.usage ? { usage: reply.usage, costUsd } : {}),
      });
    }
    this.emit(this.snapshot(provider, script.mode === 'exhausted', false, resetsAt));

    if (reply.kind === 'timeout') {
      await sleep(request.timeoutMs, request.signal);
      throw new TransportError('timeout', 'The model call timed out.');
    }
    await sleep(this.delayMs, request.signal);
    if (reply.kind === 'error') {
      throw new TransportError('model_error', 'The model call failed (fake error).', { detail: 'injected', usage, costUsd });
    }
    let output: unknown;
    const scenario = this.scenarioFor(request.prompt, request.outputSchemaId);
    const corrective = request.prompt.includes('<validation_errors>');
    const editing = request.outputSchemaId === 'engineer.code_change' || request.outputSchemaId === 'engineer.remediation';
    if (editing && (reply.kind === 'fixture' || reply.kind === 'files')) {
      // A coding call edits its workspace (only there), like the real CLI with file tools.
      if (!request.workspace || request.workspace.mode === 'read') throw new TransportError('model_error', 'A coding call needs a writable workspace (fake).');
      const role = codingRole(request.agentRole);
      const fixture = request.outputSchemaId === 'engineer.remediation' ? fakeRemediation(request.prompt, scenario) : scriptedCodeChange(role, request.prompt, scenario, corrective);
      await writeWorkspaceFiles(request.workspace.dir, reply.kind === 'files' ? reply.files : fixture.files);
      output = reply.kind === 'files' && reply.output !== undefined ? reply.output : fixture.output;
    } else if (reply.kind === 'output') {
      output = reply.output;
    } else if (reply.kind === 'invalid' || (request.outputSchemaId === 'security.review' && scenario === 'invalid_review')) {
      output = { unexpected: true };
    } else if (request.outputSchemaId === 'qa.test_plan') {
      output = fakeTestPlan(request.prompt);
    } else if (request.outputSchemaId === 'security.review') {
      output = fakeSecurityReview(request.prompt, scenario);
    } else if (request.outputSchemaId === 'qa.review') {
      output = fakeQaReview(request.prompt);
    } else if (request.outputSchemaId === 'security.release_review') {
      output = fakeSecurityReleaseReview(request.prompt, scenario);
    } else if (request.outputSchemaId === 'qa.release_verification') {
      output = fakeQaReleaseVerification(request.prompt, scenario);
    } else {
      output = FAKE_OUTPUTS[request.outputSchemaId as keyof typeof FAKE_OUTPUTS];
    }
    return {
      output,
      rawText: JSON.stringify(output),
      usage,
      costUsd,
      costSource: 'transport_reported',
      stopReason: 'end_turn',
      ...(request.workspace ? { permissionDenials: reply.permissionDenials ?? { count: 0, tools: [] } } : {}),
    };
  }
}

function codingRole(role: AgentRole | undefined): 'FRONTEND' | 'BACKEND' | 'SECURITY' | 'QA' {
  return role === 'FRONTEND' || role === 'SECURITY' || role === 'QA' ? role : 'BACKEND';
}

/** The coding fixture, adjusted by the task's scenario (secret leak, QA scope, no change). */
function scriptedCodeChange(
  role: 'FRONTEND' | 'BACKEND' | 'SECURITY' | 'QA',
  prompt: string,
  scenario: FakeScenario | null,
  corrective: boolean,
): { files: Record<string, string | null>; output: unknown } {
  const objective = objectiveFromPrompt(prompt);
  const fixture = fakeCodeChangeFiles(role, objective);
  const hash = createHash('sha256').update(objective).digest('hex').slice(0, 8);
  if (scenario === 'no_change' && (role === 'SECURITY' || role === 'QA')) {
    return {
      files: {},
      output: {
        summary: 'No change needed.',
        approach: 'Read the relevant code.',
        testsAdded: [],
        followUps: [],
        noChangeRationale: 'The input is already validated and escaped by the framework; no hardening change is needed.',
      },
    };
  }
  if (scenario === 'secret_in_file') {
    const leak = `api/src/config-${hash}.ts`;
    return corrective
      ? { files: { ...fixture.files, [leak]: null }, output: fixture.output }
      : { files: { ...fixture.files, [leak]: `export const githubToken = '${fakeLeakedToken()}';\n` }, output: fixture.output };
  }
  if (scenario === 'qa_outside_scope' && role === 'QA') {
    const helper = `api/src/qa-helper-${hash}.ts`;
    return corrective
      ? { files: { ...fixture.files, [helper]: null }, output: fixture.output }
      : { files: { ...fixture.files, [helper]: 'export const helper = 1;\n' }, output: fixture.output };
  }
  return fixture;
}
