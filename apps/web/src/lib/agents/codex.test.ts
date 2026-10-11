import { describe, expect, it } from 'vitest';
import { providerOfModel, providerRestriction, refusedModelMessage } from './codex';

describe('providerRestriction (Phase 7 ux §4.2, master decision on Q-1)', () => {
  it('refuses Codex for engineering roles, limits QA to test plans, and leaves planning roles alone', () => {
    expect(providerRestriction('openai', 'FRONTEND')).toBe('refused');
    expect(providerRestriction('openai', 'BACKEND')).toBe('refused');
    expect(providerRestriction('openai', 'SECURITY')).toBe('refused');
    expect(providerRestriction('openai', 'QA')).toBe('test_plans_only');
    for (const role of ['CEO', 'BUSINESS_ANALYST', 'PRODUCT_MANAGER', 'UI_UX', 'ENGINEERING_LEAD'] as const) expect(providerRestriction('openai', role)).toBeNull();
    expect(providerRestriction('anthropic', 'FRONTEND')).toBeNull();
    expect(providerRestriction('anthropic', 'QA')).toBeNull();
  });
  it('derives the provider from the catalog, and words the refusal', () => {
    expect(providerOfModel('gpt-5.6-terra')).toBe('openai');
    expect(providerOfModel('claude-sonnet-5-5')).toBe('anthropic');
    expect(providerOfModel('gpt-unknown')).toBeNull();
    expect(refusedModelMessage('BACKEND')).toBe('Backend Developer agents can’t work on Codex yet. Choose a Claude model.');
  });
});
