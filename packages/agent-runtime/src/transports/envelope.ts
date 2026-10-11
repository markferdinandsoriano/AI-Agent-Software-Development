import { z } from 'zod';
import { usdFromNumber } from '../money.ts';
import { TransportError, type GenerateResult, type Usage } from '../types.ts';

/** The fields we rely on from `claude -p --output-format json` (other fields are ignored). */
const envelopeSchema = z.object({
  type: z.literal('result'),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  total_cost_usd: z.number().nonnegative(),
  stop_reason: z.string().nullable().optional(),
  api_error_status: z.number().nullable().optional(),
  /** Tool uses refused by the permission policy (Phase 4 coding runs): only the tool names are kept. */
  permission_denials: z.array(z.object({ tool_name: z.string().optional() }).loose()).optional(),
  usage: z.object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
    cache_creation_input_tokens: z.number().int().nonnegative().optional(),
    cache_read_input_tokens: z.number().int().nonnegative().optional(),
  }),
});

const DETAIL_MAX = 2000;

export function parseClaudeEnvelope(stdout: string): Omit<GenerateResult, 'costSource'> {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch (cause) {
    throw new TransportError('model_error', 'The model CLI returned an unreadable response.', {
      detail: stdout.slice(0, DETAIL_MAX),
      cause,
    });
  }
  const parsed = envelopeSchema.safeParse(json);
  if (!parsed.success) {
    throw new TransportError('model_error', 'The model CLI response had an unexpected format.', {
      detail: z.prettifyError(parsed.error).slice(0, DETAIL_MAX),
    });
  }
  const envelope = parsed.data;
  const usage: Usage = {
    inputTokens: envelope.usage.input_tokens,
    outputTokens: envelope.usage.output_tokens,
    cacheReadTokens: envelope.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: envelope.usage.cache_creation_input_tokens ?? 0,
  };
  const costUsd = usdFromNumber(envelope.total_cost_usd);
  if (envelope.is_error || envelope.subtype !== 'success') {
    const status = envelope.api_error_status ? `, status ${envelope.api_error_status}` : '';
    throw new TransportError('model_error', `The model call failed (${envelope.subtype}${status}).`, {
      detail: (envelope.result ?? '').slice(0, DETAIL_MAX),
      usage,
      costUsd,
    });
  }
  if (envelope.structured_output === undefined || envelope.structured_output === null) {
    throw new TransportError('model_error', 'The model CLI response contained no structured output.', {
      detail: (envelope.result ?? '').slice(0, DETAIL_MAX),
      usage,
      costUsd,
    });
  }
  const denials = envelope.permission_denials ?? [];
  return {
    ...(envelope.permission_denials
      ? {
          permissionDenials: {
            count: denials.length,
            tools: [...new Set(denials.map((d) => (d.tool_name ?? 'unknown').slice(0, 40)))].slice(0, 10),
          },
        }
      : {}),
    output: envelope.structured_output,
    rawText: envelope.result ?? JSON.stringify(envelope.structured_output),
    usage,
    costUsd,
    stopReason: envelope.stop_reason ?? 'unknown',
  };
}
