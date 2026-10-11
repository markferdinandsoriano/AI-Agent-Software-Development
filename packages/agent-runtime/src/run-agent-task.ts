import { capEventPayload, sha256, summarizeText } from '@aico/observability';
import {
  AGENT_OUTPUT_SCHEMAS,
  agentOutputMaxBytes,
  type AgentRole,
  findOutputAcceptanceIssues,
  type ModelProvider,
  type OutputAcceptanceContext,
  outputJsonSchema,
} from '@aico/shared';
import { assemblePrompt, correctivePrompt, systemPromptFor } from './prompt.ts';
import {
  type AgentRunResult,
  type CallRecord,
  type GenerateRequest,
  type ModelTransport,
  type RuntimeEvent,
  type TaskHandoff,
  TransportError,
} from './types.ts';

export interface RunAgentTaskInput {
  handoff: TaskHandoff;
  role: AgentRole;
  /** From the pinned configuration version. */
  systemInstructions: string;
  model: string;
  /** Phase 7: the provider of the pinned configuration (recorded on every call; default `anthropic`). */
  provider?: ModelProvider;
  /** The provider's transport (the orchestrator resolves it per call from the provider, REQ-16). */
  transport: ModelTransport;
  /** Deadline for the whole run, across both calls. */
  timeoutMs: number;
  signal: AbortSignal;
  /**
   * Data for the checks Zod cannot make (C-3): the stable ids this output may cite, computed by the orchestrator
   * from the full input artifacts. A failed check is an invalid output (corrective call).
   */
  acceptanceContext?: OutputAcceptanceContext;
  /** Coding runs: the workspace the model's file tools are confined to (owned by the caller). */
  workspace?: GenerateRequest['workspace'];
  /** Each call gets the remaining run time, capped by this (WORKER_CODING_CALL_TIMEOUT_SECONDS). */
  callTimeoutMs?: number;
  /**
   * Coding runs (REQ-3): after an output passes Zod and the acceptance checks, the orchestrator checks the workspace
   * change (diff guardrails, commit, sandbox checks). A correctable failure uses the run's single corrective call,
   * shared with schema failures; a second failure of any kind ends the run with the hook's failure.
   */
  postValidate?: (output: unknown, context: PostValidateContext) => Promise<PostValidateResult>;
}

export interface PostValidateContext {
  callIndex: number;
  /** True when no corrective call is left after this one. */
  lastCall: boolean;
  /** Adds an agent event to the run (ids, counts and codes only). */
  emit(type: RuntimeEvent['type'], payload: Record<string, unknown>): void;
}

export type RunFailure = NonNullable<AgentRunResult['failure']>;

export type PostValidateResult =
  | { ok: true }
  /** Correctable: `issues` go into the corrective prompt (inert JSON); `failure` ends the run if no call is left. */
  | { ok: false; issues: string[]; failure: RunFailure }
  /** Not correctable (git or provider failure, abort): ends the run now. */
  | { ok: false; fatal: true; failure: RunFailure; status?: 'failed' | 'cancelled' | 'timed_out' };

/** One initial call plus at most one corrective call (ADR 0006, A-3). */
export const MAX_MODEL_CALLS = 2;
const PREVIEW_CHARS = 2000;
/** REQ-57: transport diagnostics kept in a failed call's event (the capture of an unclassified rate-limit signal). */
const DETAIL_CHARS = 4096;
const MAX_ISSUES = 20;

/**
 * Zod, the per-schema size cap (REQ-4), then the acceptance rules (plan rules, cross-artifact references). Exported
 * so the orchestrator can re-run exactly the same checks before accepting a result (REQ-14).
 */
export function validateAgentOutput(
  schemaId: TaskHandoff['expectedOutput']['schemaId'],
  output: unknown,
  context: OutputAcceptanceContext = {},
): { ok: true; value: unknown } | { ok: false; issues: string[] } {
  const parsed = AGENT_OUTPUT_SCHEMAS[schemaId].schema.safeParse(output);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.slice(0, MAX_ISSUES).map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    };
  }
  const bytes = Buffer.byteLength(JSON.stringify(parsed.data));
  const maxBytes = agentOutputMaxBytes(schemaId);
  if (bytes > maxBytes) {
    return { ok: false, issues: [`(root): Output is ${bytes} bytes; the limit is ${maxBytes}.`] };
  }
  const issues = findOutputAcceptanceIssues(schemaId, parsed.data, context);
  if (issues.length > 0) return { ok: false, issues: issues.slice(0, MAX_ISSUES) };
  return { ok: true, value: parsed.data };
}

/**
 * Runs one task: assemble the prompt, call the transport with the role's output JSON Schema, validate with Zod,
 * and make one corrective call if the output is invalid. Returns usage per call and events; writes nothing.
 */
export async function runAgentTask(input: RunAgentTaskInput): Promise<AgentRunResult> {
  const state = { costUnknown: false };
  const result = await run(input, state);
  return { ...result, costUnknown: state.costUnknown };
}

async function run(input: RunAgentTaskInput, state: { costUnknown: boolean }): Promise<Omit<AgentRunResult, 'costUnknown'>> {
  const { handoff, transport } = input;
  const provider: ModelProvider = input.provider ?? 'anthropic';
  const schemaId = handoff.expectedOutput.schemaId;
  const system = systemPromptFor(input.role, input.systemInstructions, schemaId);
  const jsonSchema = outputJsonSchema(schemaId, input.role);
  // The role is part of the acceptance checks (noChangeRationale is for SECURITY and QA only, A-22).
  const acceptanceContext = { ...input.acceptanceContext, role: input.role };
  const deadline = Date.now() + input.timeoutMs;
  const calls: CallRecord[] = [];
  const events: RuntimeEvent[] = [];
  const emit = (type: RuntimeEvent['type'], payload: Record<string, unknown>) =>
    events.push({ type, payload: capEventPayload(payload), at: new Date().toISOString() });

  let prompt = assemblePrompt(handoff);
  let lastIssues: string[] = [];
  let lastHookFailure: RunFailure | null = null;

  for (let callIndex = 0; callIndex < MAX_MODEL_CALLS; callIndex++) {
    const remaining = deadline - Date.now();
    const timeoutMs = input.callTimeoutMs === undefined ? remaining : Math.min(remaining, input.callTimeoutMs);
    if (remaining <= 0) {
      return { status: 'timed_out', failure: { category: 'timeout', message: 'The run timed out.', retryable: true }, calls, events };
    }
    emit('model.call', {
      callIndex,
      transport: transport.name,
      provider,
      model: input.model,
      timeoutMs,
      systemSha256: sha256(system),
      prompt: summarizeText(prompt, PREVIEW_CHARS),
    });
    const started = Date.now();
    try {
      const result = await transport.generate({
        model: input.model,
        system,
        prompt,
        outputJsonSchema: jsonSchema,
        outputSchemaId: schemaId,
        provider,
        timeoutMs,
        signal: input.signal,
        agentRole: input.role,
        ...(input.workspace ? { workspace: input.workspace } : {}),
      });
      calls.push({
        callIndex,
        transport: transport.name,
        provider,
        model: input.model,
        usage: result.usage,
        costUsd: result.costUsd,
        costSource: result.costSource,
      });
      emit('model.result', {
        callIndex,
        usage: result.usage,
        costUsd: result.costUsd,
        stopReason: result.stopReason,
        durationMs: Date.now() - started,
        output: summarizeText(result.rawText, PREVIEW_CHARS),
        ...(result.permissionDenials ? { permissionDenials: result.permissionDenials.count, permissionDeniedTools: result.permissionDenials.tools } : {}),
      });

      const validation = validateAgentOutput(schemaId, result.output, acceptanceContext);
      if (validation.ok) {
        emit('output.validated', { callIndex, schemaId, outputSha256: sha256(JSON.stringify(validation.value)) });
        if (!input.postValidate) return { status: 'succeeded', output: validation.value, calls, events };
        let checked: PostValidateResult;
        try {
          checked = await input.postValidate(validation.value, { callIndex, lastCall: callIndex + 1 >= MAX_MODEL_CALLS, emit });
        } catch {
          return {
            status: 'failed',
            failure: { category: 'tool_error', message: 'A step after the model call failed unexpectedly.', retryable: true },
            calls,
            events,
          };
        }
        if (checked.ok) return { status: 'succeeded', output: validation.value, calls, events };
        if ('fatal' in checked) return { status: checked.status ?? 'failed', failure: checked.failure, calls, events };
        lastHookFailure = checked.failure;
        lastIssues = [];
        if (callIndex + 1 >= MAX_MODEL_CALLS) break;
        // Only a run that edits a workspace is told to fix its files; a read-only reviewer corrects its output (S5-4).
        prompt = correctivePrompt(assemblePrompt(handoff), checked.issues, input.workspace && input.workspace.mode !== 'read' ? 'workspace' : 'schema');
        continue;
      }
      lastIssues = validation.issues;
      lastHookFailure = null;
      emit('output.rejected', { callIndex, schemaId, issues: validation.issues });
      prompt = correctivePrompt(assemblePrompt(handoff), validation.issues);
    } catch (error) {
      if (!(error instanceof TransportError)) {
        // An unexpected error (a bug, a malformed transport result) must not lose calls already paid for: the
        // orchestrator records `calls` as cost. Report a retryable failure instead of throwing.
        emit('model.result', {
          callIndex,
          durationMs: Date.now() - started,
          error: { category: 'model_error', message: 'Unexpected runtime error', detail: summarizeText(String(error), PREVIEW_CHARS) },
        });
        return {
          status: 'failed',
          failure: { category: 'model_error', message: 'The agent runtime failed unexpectedly.', retryable: true },
          calls,
          events,
        };
      }
      if (error.usage) {
        calls.push({
          callIndex,
          transport: transport.name,
          provider,
          model: input.model,
          usage: error.usage,
          costUsd: error.costUsd ?? null,
          costSource: 'transport_reported',
          ...(error.category === 'rate_limited' ? { rateLimited: true as const } : {}),
        });
      }
      // A call stopped mid-flight (abort) reports no usage: its cost is unknowable and is never estimated (A-3).
      const costUnknown = error.category === 'aborted' && !error.usage;
      if (costUnknown) state.costUnknown = true;
      const rateLimit = error.category === 'rate_limited' ? (error.rateLimit ?? { provider, window: null, resetsAt: null, limitType: null }) : null;
      emit('model.result', {
        callIndex,
        durationMs: Date.now() - started,
        // `detail` may hold CLI stderr: operator-only (events and logs). Never expose it through an API route.
        error: { category: error.category, message: error.message, detail: summarizeText(error.detail ?? '', DETAIL_CHARS) },
        ...(error.usage ? { usage: error.usage, costUsd: error.costUsd ?? null } : {}),
        ...(costUnknown ? { costUnknown: true } : {}),
        ...(rateLimit
          ? { rateLimited: true, provider: rateLimit.provider, window: rateLimit.window, resetsAt: rateLimit.resetsAt?.toISOString() ?? null, limitType: rateLimit.limitType }
          : {}),
      });
      if (rateLimit) {
        // REQ-45: never a failure; the orchestrator defers the job to the reset and refunds the attempt.
        return {
          status: 'deferred',
          failure: { category: 'provider_rate_limited', message: error.message, retryable: true },
          deferral: rateLimit,
          calls,
          events,
        };
      }
      if (error.category === 'policy_violation') {
        return { status: 'failed', failure: { category: 'policy_violation', message: error.message, retryable: false }, calls, events };
      }
      if (error.category === 'aborted') {
        return { status: 'cancelled', failure: { category: 'model_error', message: error.message, retryable: true }, calls, events };
      }
      if (error.category === 'timeout') {
        return { status: 'timed_out', failure: { category: 'timeout', message: error.message, retryable: true }, calls, events };
      }
      return { status: 'failed', failure: { category: 'model_error', message: error.message, retryable: error.retryable }, calls, events };
    }
  }

  if (lastHookFailure) return { status: 'failed', failure: lastHookFailure, calls, events };
  return {
    status: 'failed',
    failure: {
      category: 'validation_error',
      message: `The agent's output did not match the ${schemaId} schema${lastIssues[0] ? ` (${lastIssues[0]})` : ''}.`.slice(0, 500),
      retryable: false,
    },
    calls,
    events,
  };
}
