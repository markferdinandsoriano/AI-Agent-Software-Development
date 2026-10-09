import { describe, expect, it } from 'vitest';
import {
  agentConfigInputSchema,
  createDepartmentBodySchema,
  emailSchema,
  loginBodySchema,
  paginationQuerySchema,
  passwordSchema,
  signupBodySchema,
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
