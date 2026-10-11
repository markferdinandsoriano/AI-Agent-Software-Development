import type {
  AgentEventType,
  AgentRole,
  AgentOutputSchemaId,
  CostSource,
  ModelProvider,
  ModelTransportName,
  RunFailureCategory,
  RunStatus,
  UsageWindow,
  UsageWindowSource,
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
  /**
   * Phase 7: the provider of the calling agent's configuration. Real transports serve one provider each; the fake
   * transport labels its window snapshot with it. Defaults to `anthropic`.
   */
  provider?: ModelProvider;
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
  /** API-equivalent cost as a six-decimal USD string; null when the transport reports none (Codex). Never a limit. */
  costUsd: string | null;
  costSource: CostSource;
  stopReason: string;
  /** Present for tool-using calls (`permission_denials` in the CLI envelope). */
  permissionDenials?: PermissionDenials;
}

export interface ModelTransport {
  readonly name: ModelTransportName;
  generate(request: GenerateRequest): Promise<GenerateResult>;
}

/**
 * `rate_limited` (Phase 7, REQ-45): the provider reported its usage window exhausted (Claude `rejected` or a 429; Codex
 * "usage limit reached"); the run is deferred, never failed. `policy_violation` (A-1): the transport refuses the call
 * before spawning anything (Codex with a workspace).
 */
export type TransportErrorCategory = 'model_error' | 'timeout' | 'aborted' | 'rate_limited' | 'policy_violation';

/** What a rate-limit signal named (REQ-45): the window and its reset when the provider reported them. */
export interface RateLimitInfo {
  provider: ModelProvider;
  window: UsageWindow | null;
  resetsAt: Date | null;
  /** The provider's limit name (`seven_day_opus`, a Codex model…), at most 40 characters. */
  limitType: string | null;
}

/**
 * A failed model call. `message` is user-safe (stored on the run, shown in the UI); `detail` may contain
 * transport diagnostics such as truncated stderr and only goes to size-capped events and logs.
 */
export class TransportError extends Error {
  readonly category: TransportErrorCategory;
  readonly detail: string | undefined;
  readonly usage: Usage | undefined;
  /** Set together with `usage` when the failed call still reported accounting; null when it reported no cost. */
  readonly costUsd: string | null | undefined;
  readonly rateLimit: RateLimitInfo | undefined;
  /** False when retrying cannot help (REQ-23: the CLI binary is missing). Default: retryable. */
  readonly retryable: boolean;

  constructor(
    category: TransportErrorCategory,
    message: string,
    options: { detail?: string; usage?: Usage; costUsd?: string | null; rateLimit?: RateLimitInfo; retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'TransportError';
    this.category = category;
    this.detail = options.detail;
    this.usage = options.usage;
    this.costUsd = options.costUsd;
    this.rateLimit = options.rateLimit;
    this.retryable = options.retryable ?? true;
  }
}

/**
 * One subscription window parsed from a CLI's own report (ADR 0018). Host data: no account id, email, plan or balance.
 * `utilization` is 0–1 (Codex `used_percent / 100`).
 */
export interface WindowObservation {
  provider: ModelProvider;
  window: UsageWindow;
  utilization: number;
  resetsAt: Date;
  status: string | null;
  limited: boolean;
  limitType: string | null;
  source: UsageWindowSource;
  observedAt: Date;
  cliVersion: string | null;
}

/**
 * Receives window observations as soon as a transport parses them, also when the call later fails (REQ-35). The runtime
 * never writes the database: the worker injects a sink that does. It must not throw; it may be asynchronous.
 */
export type WindowSink = (observations: WindowObservation[]) => void;

/**
 * Phase 7 (REQ-16): the transport of each provider. The orchestrator asks for the transport of the calling agent's
 * provider per call; the fake transport serves both.
 */
export interface TransportSet {
  forProvider(provider: ModelProvider): ModelTransport;
}

/** One transport for every provider (the fake transport, and tests). */
export function singleTransport(transport: ModelTransport): TransportSet {
  return { forProvider: () => transport };
}

export function isTransportSet(value: ModelTransport | TransportSet): value is TransportSet {
  return typeof (value as TransportSet).forProvider === 'function';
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
  /** Phase 7: no spend cap (dollar limits were removed, ADR 0018); `maxTokens` is the per-run size guard. */
  limits: { maxIterations: number; timeoutSeconds: number; maxTokens: number | null };
  idempotencyKey: string;
}

/** One model call's accounting; the orchestrator writes one CostRecord per call. */
export interface CallRecord {
  callIndex: number;
  transport: ModelTransportName;
  /** Phase 7: the provider the call went to. */
  provider: ModelProvider;
  model: string;
  usage: Usage;
  /** API-equivalent cost; null when the transport reported none. */
  costUsd: string | null;
  costSource: CostSource;
  /** CR-9: the call was refused with the provider's rate-limit signal (it reported usage); it is no completed call. */
  rateLimited?: true;
}

export interface RuntimeEvent {
  type: AgentEventType;
  payload: Record<string, unknown>;
  at: string;
}

export type RuntimeStatus = Extract<RunStatus, 'succeeded' | 'failed' | 'timed_out' | 'cancelled' | 'deferred'>;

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
  /** Phase 7: set when status is `deferred` (the provider's rate-limit signal; REQ-45). */
  deferral?: RateLimitInfo;
  /**
   * QA-1 (REQ-50): true when the deferral came from a preflight exhaustion check (no model call hit the signal, e.g. a
   * nested reviewer's provider was already exhausted). Such deferrals never count toward the consecutive-deferral cap.
   */
  deferralPreflight?: boolean;
}
