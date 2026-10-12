import type { z } from 'zod';
import { catalogEntry } from '@aico/shared';
import { type ActionState, formText, zodErrorState } from '../actions/state';
import { UNKNOWN_MODEL_MESSAGE } from '../agents/codex';

/** One capability per line, so a capability may itself contain commas. */
export function parseCapabilities(raw: string): string[] {
  return raw
    .split(/\r\n|\r|\n/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** One link per line; repeated links are dropped so pasting one twice is not an error. */
export function parseSkills(raw: string): string[] {
  return [...new Set(parseCapabilities(raw))];
}

/** Empty → null (not set); anything else → a number, NaN when invalid so the schema reports it. */
export function optionalInteger(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/**
 * The config body from the form. The provider is never typed: it comes from the chosen model's catalog entry
 * (REQ-15). An id outside the catalog keeps `anthropic`, so the schema's "unknown model" check reports it on `model`.
 */
export function agentConfigFromForm(formData: FormData): Record<string, unknown> {
  const model = formText(formData, 'model');
  return {
    provider: catalogEntry(model)?.provider ?? 'anthropic',
    model,
    systemInstructions: formText(formData, 'systemInstructions'),
    capabilities: parseCapabilities(formText(formData, 'capabilities')),
    skills: parseSkills(formText(formData, 'skills')),
    maxTokensPerRun: optionalInteger(formText(formData, 'maxTokensPerRun')),
  };
}

/**
 * zodErrorState, with readable messages: a token limit that was not a whole number (it reaches the schema as NaN), and
 * a model outside the catalog ("Unknown model for provider" becomes "Choose a model from the list.", ux §4.1).
 */
export function agentConfigErrorState(error: z.ZodError, values: Record<string, string>): ActionState {
  const state = zodErrorState(error, values);
  if (state.status !== 'error') return state;
  for (const key of ['model', 'config.model']) if (state.fieldErrors[key]) state.fieldErrors[key] = [UNKNOWN_MODEL_MESSAGE];
  if (!Number.isNaN(optionalInteger(values.maxTokensPerRun ?? ''))) return state;
  const message = ['Enter a whole number, for example 5000.'];
  for (const key of ['maxTokensPerRun', 'config.maxTokensPerRun']) if (state.fieldErrors[key]) state.fieldErrors[key] = message;
  return state;
}
