import { describe, expect, it } from 'vitest';
import { AGENT_ROLE_LABELS, AGENT_ROLES, isKnownModel, MODEL_CATALOG } from './agents.ts';

describe('agent constants', () => {
  it('has a label for every role', () => {
    for (const role of AGENT_ROLES) expect(AGENT_ROLE_LABELS[role]).toMatch(/\S/);
  });

  it('catalogs the four Claude models, then the eight Codex models with gpt-5.6-terra first', () => {
    expect(MODEL_CATALOG.map((m) => m.id)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-1',
      'gpt-5.6-terra',
      'gpt-6.1-sol',
      'gpt-6-astra',
      'gpt-6-sol',
      'gpt-6-luna',
      'gpt-5.6-sol',
      'gpt-5.6-luna',
      'gpt-5.5',
    ]);
    expect(MODEL_CATALOG.filter((m) => m.provider === 'openai')).toHaveLength(8);
  });

  it('recognises catalogued models only for their provider', () => {
    expect(isKnownModel('anthropic', 'claude-sonnet-5-5')).toBe(true);
    expect(isKnownModel('anthropic', 'gpt-5')).toBe(false);
    expect(isKnownModel('openai', 'claude-sonnet-5-5')).toBe(false);
    expect(isKnownModel('openai', 'gpt-5.6-terra')).toBe(true);
    expect(isKnownModel('anthropic', 'gpt-5.6-terra')).toBe(false);
  });
});
