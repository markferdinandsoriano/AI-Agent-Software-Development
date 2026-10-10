import { describe, expect, it } from 'vitest';
import { AGENT_ROLE_LABELS, AGENT_ROLES, isKnownModel, MODEL_CATALOG } from './agents.ts';

describe('agent constants', () => {
  it('has a label for every role', () => {
    for (const role of AGENT_ROLES) expect(AGENT_ROLE_LABELS[role]).toMatch(/\S/);
  });

  it('catalogs the four Claude models', () => {
    expect(MODEL_CATALOG.map((m) => m.id)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-1',
    ]);
  });

  it('recognises catalogued models only for their provider', () => {
    expect(isKnownModel('anthropic', 'claude-sonnet-5-5')).toBe(true);
    expect(isKnownModel('anthropic', 'gpt-5')).toBe(false);
    expect(isKnownModel('openai', 'claude-sonnet-5-5')).toBe(false);
  });
});
