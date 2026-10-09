import { formText } from '../actions/state';

/** One capability per line, so a capability may itself contain commas. */
export function parseCapabilities(raw: string): string[] {
  return raw
    .split(/\r\n|\r|\n/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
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
    maxTokensPerRun: optionalInteger(formText(formData, 'maxTokensPerRun')),
    dailyCostLimitUsd: dailyLimit === '' ? null : dailyLimit,
  };
}
