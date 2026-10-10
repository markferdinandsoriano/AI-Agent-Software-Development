import type { AgentOutputSchemaId, BusinessAnalystRequirementsOutput, CeoDelegationOutput } from '@aico/shared';
import { TransportError, type GenerateRequest, type GenerateResult, type ModelTransport, type Usage } from '../types.ts';

/**
 * Deterministic outputs for tests and e2e. Costs are fake (transport `fake`) and must never be shown as real.
 * The CEO fixture delegates requirements to the Business Analyst and a backlog to the Product Manager, which
 * Phase 2A records as blocked (role_not_runnable_until_phase_3).
 */
export const FAKE_OUTPUTS: { 'ceo.delegation': CeoDelegationOutput; 'business_analyst.requirements': BusinessAnalystRequirementsOutput } = {
  'ceo.delegation': {
    summary: 'Start with requirements discovery, then plan the backlog once requirements are agreed.',
    delegations: [
      {
        key: 'requirements',
        role: 'BUSINESS_ANALYST',
        title: 'Specify requirements',
        objective: 'Turn the brief into user stories, functional and non-functional requirements.',
        acceptanceCriteria: ['Every user story has acceptance criteria.', 'Requirements are prioritized.'],
        dependsOn: [],
      },
      {
        key: 'backlog',
        role: 'PRODUCT_MANAGER',
        title: 'Plan the backlog',
        objective: 'Turn the requirements into a prioritized backlog with milestones.',
        acceptanceCriteria: ['The backlog is ordered by priority.'],
        dependsOn: ['requirements'],
      },
    ],
  },
  'business_analyst.requirements': {
    summary: 'A minimal first release covering the core workflow described in the brief.',
    userStories: [
      {
        asA: 'project owner',
        iWant: 'to describe what I need in a brief',
        soThat: 'the team can start work without a meeting',
        acceptanceCriteria: ['A brief can be submitted.', 'The brief is visible on the project page.'],
      },
    ],
    functionalRequirements: [
      { id: 'FR-1', statement: 'The system stores each submitted brief.', priority: 'must' },
      { id: 'FR-2', statement: 'The system shows the status of every task.', priority: 'should' },
    ],
    nonFunctionalRequirements: ['Pages meet WCAG 2.2 AA.'],
    assumptions: ['A single owner submits briefs.'],
    openQuestions: ['Which integrations are needed first?'],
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
