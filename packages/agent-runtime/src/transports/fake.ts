import type {
  AgentOutputSchemaId,
  BusinessAnalystRequirementsOutput,
  CeoDelegationOutput,
  EngineeringLeadTechnicalPlanOutput,
  ProductManagerBacklogOutput,
} from '@aico/shared';
import { TransportError, type GenerateRequest, type GenerateResult, type ModelTransport, type Usage } from '../types.ts';

/**
 * Deterministic outputs for tests and e2e. Costs are fake (transport `fake`) and must never be shown as real.
 * The CEO fixture lists the planning delegations out of dependency order and with no dependencies between them
 * (the orchestrator adds BA → PM → ENGINEERING_LEAD), plus one FRONTEND task recorded as blocked until Phase 4
 * (REQ-33, A-19). The BA, PM and Eng Lead fixtures cite each other's ids consistently.
 */
export const FAKE_OUTPUTS: {
  'ceo.delegation': CeoDelegationOutput;
  'business_analyst.requirements': BusinessAnalystRequirementsOutput;
  'product_manager.backlog': ProductManagerBacklogOutput;
  'engineering_lead.technical_plan': EngineeringLeadTechnicalPlanOutput;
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
      {
        key: 'web-app',
        role: 'FRONTEND',
        title: 'Build the web app',
        objective: 'Implement the user interface from the technical plan.',
        acceptanceCriteria: ['The core workflow works end to end.'],
        dependsOn: ['technical-plan'],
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
};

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
};

/** What the fake does on one call. `usage`/`costUsd` override the fixture accounting. */
export type FakeReply = (
  | { kind: 'fixture' }
  | { kind: 'output'; output: unknown }
  | { kind: 'invalid' }
  | { kind: 'error' }
  | { kind: 'timeout' }
) & { usage?: Usage; costUsd?: string };

export type FakeResponder = (request: GenerateRequest, callIndex: number) => FakeReply;

export interface FakeTransportOptions {
  /** Defaults to returning the fixture for the requested schema. */
  respond?: FakeResponder;
  /** Simulated latency per call (lets e2e observe running state). */
  delayMs?: number;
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

  constructor(options: FakeTransportOptions = {}) {
    this.respond = options.respond ?? (() => ({ kind: 'fixture' }));
    this.delayMs = options.delayMs ?? 0;
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    const callIndex = this.requests.length;
    this.requests.push(request);
    if (request.signal.aborted) throw new TransportError('aborted', 'The run was stopped before the model call.');
    const reply = this.respond(request, callIndex);
    const accounting = FAKE_USAGE[request.outputSchemaId];
    const usage = reply.usage ?? accounting.usage;
    const costUsd = reply.costUsd ?? accounting.costUsd;

    if (reply.kind === 'timeout') {
      await sleep(request.timeoutMs, request.signal);
      throw new TransportError('timeout', 'The model call timed out.');
    }
    await sleep(this.delayMs, request.signal);
    if (reply.kind === 'error') {
      throw new TransportError('model_error', 'The model call failed (fake error).', { detail: 'injected', usage, costUsd });
    }
    const output =
      reply.kind === 'output' ? reply.output : reply.kind === 'invalid' ? { unexpected: true } : FAKE_OUTPUTS[request.outputSchemaId];
    return { output, rawText: JSON.stringify(output), usage, costUsd, costSource: 'transport_reported', stopReason: 'end_turn' };
  }
}
