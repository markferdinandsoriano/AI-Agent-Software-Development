import { describe, expect, it } from 'vitest';
import { diffAgentConfig, type DiffableConfig } from './diff.ts';

const base: DiffableConfig = {
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  systemInstructions: 'A',
  capabilities: ['planning'],
  skills: [],
  maxTokensPerRun: null,
};

describe('diffAgentConfig', () => {
  it('returns no changes for identical configs', () => {
    expect(diffAgentConfig(base, { ...base, capabilities: ['planning'] })).toEqual([]);
  });

  it('reports a provider change (Phase 7)', () => {
    expect(diffAgentConfig(base, { ...base, provider: 'openai', model: 'gpt-5.6-terra' }).map((c) => c.field)).toEqual(['provider', 'model']);
  });

  it('reports each changed field with display values', () => {
    const changes = diffAgentConfig(base, {
      ...base,
      model: 'claude-opus-5-5',
      capabilities: ['planning', 'reporting'],
      maxTokensPerRun: 5000,
    });
    expect(changes).toEqual([
      { field: 'model', label: 'Model', before: 'claude-sonnet-5-5', after: 'claude-opus-5-5' },
      { field: 'capabilities', label: 'Capabilities', before: 'planning', after: 'planning, reporting' },
      { field: 'maxTokensPerRun', label: 'Max tokens per run', before: 'Not set', after: '5000' },
    ]);
  });

  it('distinguishes capability lists that render identically', () => {
    expect(diffAgentConfig({ ...base, capabilities: ['a, b'] }, { ...base, capabilities: ['a', 'b'] })).toHaveLength(1);
    expect(diffAgentConfig({ ...base, capabilities: [] }, { ...base, capabilities: ['None'] })).toHaveLength(1);
  });

  it('treats capability order as a change', () => {
    const changes = diffAgentConfig({ ...base, capabilities: ['a', 'b'] }, { ...base, capabilities: ['b', 'a'] });
    expect(changes.map((c) => c.field)).toEqual(['capabilities']);
  });

  it('has no dollar field (Phase 7: dollar limits removed)', () => {
    expect(diffAgentConfig({ ...base, maxTokensPerRun: null }, { ...base, maxTokensPerRun: 0 })).toEqual([
      { field: 'maxTokensPerRun', label: 'Max tokens per run', before: 'Not set', after: '0' },
    ]);
  });

  it('renders comma-containing capabilities differently from split ones', () => {
    const [change] = diffAgentConfig({ ...base, capabilities: ['a, b'] }, { ...base, capabilities: ['a', 'b'] });
    expect(change?.before).toBe('"a, b"');
    expect(change?.after).toBe('a, b');
  });

  it('reports skill changes with the Skills label, order-sensitively', () => {
    const a = 'https://example.com/a';
    const b = 'https://example.com/b';
    expect(diffAgentConfig({ ...base, skills: [] }, { ...base, skills: [] })).toEqual([]);
    expect(diffAgentConfig({ ...base, skills: [] }, { ...base, skills: [a] })).toEqual([
      { field: 'skills', label: 'Skills', before: 'None', after: a },
    ]);
    expect(diffAgentConfig({ ...base, skills: [a, b] }, { ...base, skills: [b, a] }).map((c) => c.field)).toEqual([
      'skills',
    ]);
  });
});
