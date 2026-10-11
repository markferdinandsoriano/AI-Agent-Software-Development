import { describe, expect, it } from 'vitest';
import { agentConfigInputSchema, configVersionInputSchema } from './agents.ts';

const base = {
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  systemInstructions: 'Be helpful.',
  capabilities: [],
  maxTokensPerRun: null,
  dailyCostLimitUsd: null,
};

function parseSkills(skills: unknown) {
  return agentConfigInputSchema.safeParse({ ...base, skills });
}

function messages(skills: unknown): string[] {
  const result = parseSkills(skills);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

describe('agent config skills', () => {
  it('defaults to an empty list when omitted', () => {
    expect(agentConfigInputSchema.parse(base).skills).toEqual([]);
  });

  it('a new config version may omit skills (kept from the previous version) or send [] to clear them (API-1)', () => {
    expect(configVersionInputSchema.parse(base).skills).toBeUndefined();
    expect(configVersionInputSchema.parse({ ...base, skills: [] }).skills).toEqual([]);
    expect(configVersionInputSchema.parse({ ...base, skills: ['https://example.com/a'] }).skills).toEqual(['https://example.com/a']);
    expect(configVersionInputSchema.safeParse({ ...base, skills: ['http://example.com/a'] }).success).toBe(false);
    expect(configVersionInputSchema.safeParse({ ...base, skills: null }).success).toBe(false);
    expect(configVersionInputSchema.safeParse({ ...base, model: 'gpt-5' }).success).toBe(false);
  });

  it('accepts https links from any host, including query strings and fragments', () => {
    const links = [
      'https://github.com/anthropics/skills/tree/main/skills/pdf',
      'https://github.com/acme/skills/blob/main/SKILL.md?plain=1#readme',
      'https://skills.example.org/writing/SKILL.md',
    ];
    expect(parseSkills(links).data?.skills).toEqual(links);
  });

  it('trims links', () => {
    expect(parseSkills(['  https://example.com/skill  ']).data?.skills).toEqual(['https://example.com/skill']);
  });

  it.each([
    'http://example.com/skill',
    'javascript:alert(1)',
    'data:text/html,hi',
    '/relative/SKILL.md',
    'not a link',
    '',
  ])('rejects %j as not an https link', (link) => {
    expect(messages([link])).toContain('Enter an https:// link');
  });

  it('rejects links with credentials', () => {
    expect(messages(['https://user:secret@example.com/skill'])).toContain('Links must not contain credentials');
    expect(messages(['https://user@example.com/skill'])).toContain('Links must not contain credentials');
  });

  it.each(['https://git\nhub.com/x', 'https://example.com/a b', 'https://example.com/\tx'])(
    'rejects whitespace and control characters inside %j',
    (link) => {
      expect(messages([link])).toContain('Enter an https:// link');
    },
  );

  it('rejects over-long links and null characters', () => {
    expect(messages([`https://example.com/${'a'.repeat(2_048)}`])).toContain('Must be at most 2048 characters');
    expect(parseSkills(['https://example.com/a\u0000b']).success).toBe(false);
  });

  it('allows at most 20 skills', () => {
    const links = Array.from({ length: 21 }, (_, i) => `https://example.com/skill-${i}`);
    expect(parseSkills(links.slice(0, 20)).success).toBe(true);
    expect(messages(links)).toContain('At most 20 skills');
  });

  it('rejects duplicates', () => {
    expect(messages(['https://example.com/a', 'https://example.com/a'])).toContain('Skills must be unique');
  });

  it('reports the failing item path', () => {
    const result = parseSkills(['https://example.com/a', 'http://example.com/b']);
    expect(result.error?.issues[0]?.path).toEqual(['skills', 1]);
  });
});
