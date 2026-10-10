import type { z } from 'zod';
import { type ActionState, formText, zodErrorState } from '../actions/state';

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

export function agentConfigFromForm(formData: FormData): Record<string, unknown> {
  const dailyLimit = formText(formData, 'dailyCostLimitUsd').trim();
  return {
    provider: 'anthropic',
    model: formText(formData, 'model'),
    systemInstructions: formText(formData, 'systemInstructions'),
    capabilities: parseCapabilities(formText(formData, 'capabilities')),
    skills: parseSkills(formText(formData, 'skills')),
    maxTokensPerRun: optionalInteger(formText(formData, 'maxTokensPerRun')),
    dailyCostLimitUsd: dailyLimit === '' ? null : dailyLimit,
  };
}

/** zodErrorState, with a readable message when the token limit was not a whole number (it reaches the schema as NaN). */
export function agentConfigErrorState(error: z.ZodError, values: Record<string, string>): ActionState {
  const state = zodErrorState(error, values);
  if (state.status !== 'error' || !Number.isNaN(optionalInteger(values.maxTokensPerRun ?? ''))) return state;
  const message = ['Enter a whole number, for example 5000.'];
  for (const key of ['maxTokensPerRun', 'config.maxTokensPerRun']) if (state.fieldErrors[key]) state.fieldErrors[key] = message;
  return state;
}
