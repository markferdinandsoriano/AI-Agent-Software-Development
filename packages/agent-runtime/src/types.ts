import type {
  AgentEventType,
  AgentRole,
  AgentOutputSchemaId,
  CostSource,
  ModelTransportName,
  RunFailureCategory,
  RunStatus,
} from '@aico/shared';

/** Token usage of one model call. `inputTokens` excludes cache reads and writes, which are counted separately. */
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

export function totalTokens(usage: Usage): number {
  return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
}

export interface GenerateRequest {
  model: string;
  system: string;
  prompt: string;
  outputJsonSchema: object;
  /** Lets the fake transport pick its fixture; real transports ignore it. */
  outputSchemaId: AgentOutputSchemaId;
  maxOutputTokens?: number;
  /** Transport-level spend cap for this call (decimal string), e.g. `claude --max-budget-usd`. */
  maxBudgetUsd: string;
  timeoutMs: number;
  signal: AbortSignal;
  /**
   * Coding runs (Phase 4, ADR 0010): the model gets file tools (Read, Write, Edit, Glob, Grep) confined to this
   * directory, which is its working directory. The caller owns it: the transport neither creates nor deletes it.
   * `mode: 'read'` (Phase 5 reviewers, ADR 0013): Read, Glob and Grep only, no permission mode. Default `edit`.
   * Without it the call has no tools at all.
   */
  workspace?: { dir: string; mode?: 'edit' | 'read' };
  /** Lets the fake transport pick a role's fixture (frontend vs backend files); real transports ignore it. */
  agentRole?: AgentRole;
}

/** Tool uses the CLI refused (outside the workspace): the count and tool names only, never paths (UX §10). */
export interface PermissionDenials {
  count: number;
  tools: string[];
}

export interface GenerateResult {
  output: unknown;
  rawText: string;
  usage: Usage;
  /** Six-decimal USD string. */
  costUsd: string;
  costSource: CostSource;
  stopReason: string;
  /** Present for tool-using calls (`permission_denials` in the CLI envelope). */
  permissionDenials?: PermissionDenials;
}

export interface ModelTransport {
  readonly name: ModelTransportName;
  generate(request: GenerateRequest): Promise<GenerateResult>;
}

export type TransportErrorCategory = 'model_error' | 'timeout' | 'aborted';

/**
 * A failed model call. `message` is user-safe (stored on the run, shown in the UI); `detail` may contain
 * transport diagnostics such as truncated stderr and only goes to size-capped events and logs.
 */
export class TransportError extends Error {
  readonly category: TransportErrorCategory;
  readonly detail: string | undefined;
  readonly usage: Usage | undefined;
  readonly costUsd: string | undefined;

  constructor(
    category: TransportErrorCategory,
    message: string,
    options: { detail?: string; usage?: Usage; costUsd?: string; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'TransportError';
    this.category = category;
    this.detail = options.detail;
    this.usage = options.usage;
    this.costUsd = options.costUsd;
  }
}

/**
 * Reference to a stored artifact (Phase 3: the latest artifact of each succeeded dependency). Carries no storage key
 * (S7): the orchestrator keeps keys to itself, and refs are never written into the prompt.
 */
export interface ArtifactRef {
  artifactId: string;
  kind:
    | 'requirements'
    | 'backlog'
    | 'technical_plan'
    | 'design_spec'
    | 'architecture'
    | 'code_change'
    | 'test_plan'
    | 'test_report'
    | 'security_report'
    | 'release_report';
  version: number;
  sha256: string;
}

/** Created by the orchestrator for one run; immutable (docs/architecture/agent-execution-contract.md). */
export interface TaskHandoff {
  /** Equal to the AgentRun id in Phase 2A. */
  handoffId: string;
  organizationId: string;
  projectId: string;
  taskId: string;
  fromAgentId: string | null;
  toAgentId: string;
  agentConfigVersionId: string;
  objective: string;
  context: { summary: string; artifactRefs: ArtifactRef[] };
  requiredInputs: Record<string, unknown>;
  expectedOutput: { schemaId: AgentOutputSchemaId; schemaVersion: number };
  acceptanceCriteria: string[];
  limits: { maxIterations: number; timeoutSeconds: number; maxTokens: number | null; maxCostUsd: string };
  idempotencyKey: string;
}

/** One model call's accounting; the orchestrator writes one CostRecord per call. */
export interface CallRecord {
  callIndex: number;
  transport: ModelTransportName;
  model: string;
  usage: Usage;
  costUsd: string;
  costSource: CostSource;
}

export interface RuntimeEvent {
  type: AgentEventType;
  payload: Record<string, unknown>;
  at: string;
}

export type RuntimeStatus = Extract<RunStatus, 'succeeded' | 'failed' | 'timed_out' | 'cancelled'>;

/** What one run produced. The runtime never writes to the database; the orchestrator decides acceptance. */
export interface AgentRunResult {
  status: RuntimeStatus;
  /** Present only when status is succeeded: the Zod-validated output. */
  output?: unknown;
  failure?: { category: RunFailureCategory; message: string; retryable: boolean };
  calls: CallRecord[];
  events: RuntimeEvent[];
  /** True when a call was stopped mid-flight: its cost was never reported, so `calls` omits it (A-3). */
  costUnknown: boolean;
}
