import { describe, expect, it } from 'vitest';
import {
  agentConfigInputSchema,
  createDepartmentBodySchema,
  emailSchema,
  loginBodySchema,
  paginationQuerySchema,
  passwordSchema,
  signupBodySchema,
  updateAgentBodySchema,
  updateDepartmentBodySchema,
} from './index.ts';

const validConfig = {
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  systemInstructions: 'You are the CEO.',
  capabilities: ['planning'],
  maxTokensPerRun: 100_000,
  dailyCostLimitUsd: '25.50',
};

describe('nameSchema normalisation', () => {
  it('NFC-normalises composed and decomposed forms identically', () => {
    const composed = createDepartmentBodySchema.parse({ name: '\u00e9' }).name;
    const decomposed = createDepartmentBodySchema.parse({ name: 'e\u0301' }).name;
    expect(decomposed).toBe(composed);
  });
});

describe('emailSchema', () => {
  it('trims and lowercases', () => {
    expect(emailSchema.parse('  Owner@Example.COM ')).toBe('owner@example.com');
  });
  it('rejects malformed addresses', () => {
    expect(emailSchema.safeParse('not-an-email').success).toBe(false);
  });
  it('normalises login and signup bodies identically', () => {
    const login = loginBodySchema.parse({ email: ' A@B.co ', password: 'x' });
    const signup = signupBodySchema.parse({
      name: 'A',
      email: 'a@b.CO',
      password: 'correct horse battery',
      organizationName: 'Org',
    });
    expect(login.email).toBe(signup.email);
  });
});

describe('passwordSchema', () => {
  it('requires 12 to 128 characters', () => {
    expect(passwordSchema.safeParse('a'.repeat(11)).success).toBe(false);
    expect(passwordSchema.safeParse('a'.repeat(12)).success).toBe(true);
    expect(passwordSchema.safeParse('a'.repeat(128)).success).toBe(true);
    expect(passwordSchema.safeParse('a'.repeat(129)).success).toBe(false);
  });
});

describe('names', () => {
  it('rejects whitespace-only names after trimming', () => {
    expect(createDepartmentBodySchema.safeParse({ name: '    ' }).success).toBe(false);
  });
  it('accepts a name at the maximum length and rejects one over it', () => {
    expect(createDepartmentBodySchema.safeParse({ name: 'x'.repeat(80) }).success).toBe(true);
    expect(createDepartmentBodySchema.safeParse({ name: 'x'.repeat(81) }).success).toBe(false);
  });
  it('turns an empty description into null', () => {
    expect(createDepartmentBodySchema.parse({ name: 'Ops', description: '   ' }).description).toBeNull();
  });
  it('requires at least one field on update', () => {
    expect(updateDepartmentBodySchema.safeParse({}).success).toBe(false);
  });
});

describe('agentConfigInputSchema', () => {
  it('accepts a valid config', () => {
    expect(agentConfigInputSchema.safeParse(validConfig).success).toBe(true);
  });
  it('rejects models outside the catalog', () => {
    const result = agentConfigInputSchema.safeParse({ ...validConfig, model: 'gpt-5' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['model']);
  });
  it('rejects duplicate capabilities case-insensitively', () => {
    expect(agentConfigInputSchema.safeParse({ ...validConfig, capabilities: ['Planning', 'planning'] }).success).toBe(
      false,
    );
  });
  it('validates the USD amount format', () => {
    expect(agentConfigInputSchema.safeParse({ ...validConfig, dailyCostLimitUsd: '10' }).success).toBe(true);
    expect(agentConfigInputSchema.safeParse({ ...validConfig, dailyCostLimitUsd: '10.123' }).success).toBe(false);
    expect(agentConfigInputSchema.safeParse({ ...validConfig, dailyCostLimitUsd: '-1' }).success).toBe(false);
    expect(agentConfigInputSchema.safeParse({ ...validConfig, dailyCostLimitUsd: null }).success).toBe(true);
  });
});

describe('paginationQuerySchema', () => {
  it('coerces limit and applies the default', () => {
    expect(paginationQuerySchema.parse({}).limit).toBe(25);
    expect(paginationQuerySchema.parse({ limit: '50' }).limit).toBe(50);
    expect(paginationQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
  });
});

describe('input hardening', () => {
  it('rejects NUL characters in names, descriptions, capabilities and instructions', () => {
    expect(createDepartmentBodySchema.safeParse({ name: 'a\u0000b' }).success).toBe(false);
    expect(createDepartmentBodySchema.safeParse({ name: 'Ops', description: 'a\u0000b' }).success).toBe(false);
    expect(agentConfigInputSchema.safeParse({ ...validConfig, capabilities: ['a\u0000b'] }).success).toBe(false);
    expect(agentConfigInputSchema.safeParse({ ...validConfig, systemInstructions: 'a\u0000b' }).success).toBe(false);
  });
  it('rejects names made only of zero-width characters', () => {
    expect(createDepartmentBodySchema.safeParse({ name: '\u200B' }).success).toBe(false);
    expect(createDepartmentBodySchema.safeParse({ name: '\u200B\u200D' }).success).toBe(false);
    expect(createDepartmentBodySchema.safeParse({ name: 'Ops\u200B' }).success).toBe(true);
  });
  it('requires a defined value on update bodies', () => {
    expect(updateDepartmentBodySchema.safeParse({ name: undefined }).success).toBe(false);
    expect(updateAgentBodySchema.safeParse({ name: undefined }).success).toBe(false);
    expect(updateAgentBodySchema.safeParse({ enabled: false }).success).toBe(true);
  });
  it('accepts only plain digit strings or numbers for limit', () => {
    for (const bad of ['0', '101', 'abc', '0x10', '1e1', ' 5 ', '-1', '1.5']) {
      expect(paginationQuerySchema.safeParse({ limit: bad }).success, bad).toBe(false);
    }
    expect(paginationQuerySchema.parse({ limit: 7 }).limit).toBe(7);
    expect(paginationQuerySchema.parse({ limit: '100' }).limit).toBe(100);
  });
  it('reports a single Required issue for empty and zero-width names', () => {
    for (const name of ['', '   ', '\u200B']) {
      const result = createDepartmentBodySchema.safeParse({ name });
      expect(result.error?.issues.map((i) => [i.path, i.message])).toEqual([[['name'], 'Required']]);
    }
  });
});
