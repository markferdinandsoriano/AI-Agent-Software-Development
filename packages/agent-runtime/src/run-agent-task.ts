import { capEventPayload, sha256, summarizeText } from '@aico/observability';
import {
  AGENT_OUTPUT_SCHEMAS,
  agentOutputMaxBytes,
  type AgentRole,
  findOutputAcceptanceIssues,
  type OutputAcceptanceContext,
  outputJsonSchema,
} from '@aico/shared';
import { fromMicros, toMicros } from './money.ts';
import { assemblePrompt, correctivePrompt, systemPromptFor } from './prompt.ts';
import {
  type AgentRunResult,
  type CallRecord,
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
  transport: ModelTransport;
  /** Spend cap for the whole run (decimal string); each call gets what earlier calls left. */
  maxBudgetUsd: string;
  /** Deadline for the whole run, across both calls. */
  timeoutMs: number;
  signal: AbortSignal;
  /**
   * Data for the checks Zod cannot make (C-3): the stable ids this output may cite, computed by the orchestrator
   * from the full input artifacts. A failed check is an invalid output (corrective call).
   */
  acceptanceContext?: OutputAcceptanceContext;
}

/** One initial call plus at most one corrective call (ADR 0006, A-3). */
export const MAX_MODEL_CALLS = 2;
const PREVIEW_CHARS = 2000;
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
  const schemaId = handoff.expectedOutput.schemaId;
  const system = systemPromptFor(input.role, input.systemInstructions);
  const jsonSchema = outputJsonSchema(schemaId);
  const deadline = Date.now() + input.timeoutMs;
  const calls: CallRecord[] = [];
  const events: RuntimeEvent[] = [];
  const emit = (type: RuntimeEvent['type'], payload: Record<string, unknown>) =>
    events.push({ type, payload: capEventPayload(payload), at: new Date().toISOString() });

  let remainingMicros = toMicros(input.maxBudgetUsd);
  let prompt = assemblePrompt(handoff);
  let lastIssues: string[] = [];

  for (let callIndex = 0; callIndex < MAX_MODEL_CALLS; callIndex++) {
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) {
      return { status: 'timed_out', failure: { category: 'timeout', message: 'The run timed out.', retryable: true }, calls, events };
    }
    const maxBudgetUsd = fromMicros(remainingMicros);
    emit('model.call', {
      callIndex,
      transport: transport.name,
      model: input.model,
      maxBudgetUsd,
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
        maxBudgetUsd,
        timeoutMs,
        signal: input.signal,
      });
      calls.push({
        callIndex,
        transport: transport.name,
        model: input.model,
        usage: result.usage,
        costUsd: result.costUsd,
        costSource: result.costSource,
      });
      remainingMicros -= toMicros(result.costUsd);
      emit('model.result', {
        callIndex,
        usage: result.usage,
        costUsd: result.costUsd,
        stopReason: result.stopReason,
        durationMs: Date.now() - started,
        output: summarizeText(result.rawText, PREVIEW_CHARS),
      });

      const validation = validateAgentOutput(schemaId, result.output, input.acceptanceContext);
      if (validation.ok) {
        emit('output.validated', { callIndex, schemaId, outputSha256: sha256(JSON.stringify(validation.value)) });
        return { status: 'succeeded', output: validation.value, calls, events };
      }
      lastIssues = validation.issues;
      emit('output.rejected', { callIndex, schemaId, issues: validation.issues });
      if (remainingMicros <= 0n) break;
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
      if (error.usage && error.costUsd) {
        calls.push({
          callIndex,
          transport: transport.name,
          model: input.model,
          usage: error.usage,
          costUsd: error.costUsd,
          costSource: 'transport_reported',
        });
      }
      // A call stopped mid-flight (abort) reports no usage: its cost is unknowable and is never estimated (A-3);
      // `--max-budget-usd` bounds it.
      const costUnknown = error.category === 'aborted' && !(error.usage && error.costUsd);
      if (costUnknown) state.costUnknown = true;
      emit('model.result', {
        callIndex,
        durationMs: Date.now() - started,
        // `detail` may hold CLI stderr: operator-only (events and logs). Never expose it through an API route.
        error: { category: error.category, message: error.message, detail: summarizeText(error.detail ?? '', PREVIEW_CHARS) },
        ...(error.usage ? { usage: error.usage, costUsd: error.costUsd } : {}),
        ...(costUnknown ? { costUnknown: true } : {}),
      });
      if (error.category === 'aborted') {
        return { status: 'cancelled', failure: { category: 'model_error', message: error.message, retryable: true }, calls, events };
      }
      if (error.category === 'timeout') {
        return { status: 'timed_out', failure: { category: 'timeout', message: error.message, retryable: true }, calls, events };
      }
      return { status: 'failed', failure: { category: 'model_error', message: error.message, retryable: true }, calls, events };
    }
  }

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
