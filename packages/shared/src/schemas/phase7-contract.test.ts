import { describe, expect, it } from 'vitest';
import {
  agentConfigInputSchema,
  AGENT_EVENT_TYPES,
  catalogEntry,
  deferralRunAfter,
  ERROR_CODES,
  isProviderSupportedForRole,
  isWindowExhausted,
  LIVE_EVENT_TYPES,
  MODEL_PROVIDER_LABELS,
  MODEL_PROVIDERS,
  MODEL_TRANSPORTS,
  PROVIDER_TRANSPORTS,
  providerExhaustion,
  providerSupportsWorkspace,
  RELEASE_PHASES,
  RUN_EVENT_PREVIEW_FIELDS,
  RUN_FAILURE_CATEGORIES,
  RUN_FAILURE_DETAILS,
  RUN_STATUSES,
  runDeferralSchema,
  updateOrganizationSettingsBodySchema,
  USAGE_DEFERRAL,
  usageResponseSchema,
  usageSubscriptionsResponseSchema,
  waitingForSchema,
} from '../index.ts';

const now = new Date('2026-10-11T12:00:00.000Z');
const later = new Date('2026-10-11T14:00:00.000Z');
const earlier = new Date('2026-10-11T10:00:00.000Z');

describe('Phase 7 vocabulary', () => {
  it('adds the openai provider, the codex-cli transport and the deferral states', () => {
    expect(MODEL_PROVIDERS).toEqual(['anthropic', 'openai']);
    expect(MODEL_PROVIDER_LABELS).toEqual({ anthropic: 'Claude', openai: 'OpenAI Codex' });
    expect(MODEL_TRANSPORTS).toContain('codex-cli');
    expect(PROVIDER_TRANSPORTS).toEqual({ anthropic: 'claude-cli', openai: 'codex-cli' });
    expect(RUN_STATUSES).toContain('deferred');
    expect(RUN_FAILURE_CATEGORIES).toContain('provider_rate_limited');
    expect(RUN_FAILURE_DETAILS).toContain('provider_unsupported_for_purpose');
    expect(RELEASE_PHASES).toContain('waiting_for_usage_window');
    expect(AGENT_EVENT_TYPES).toContain('run.deferred');
    expect(ERROR_CODES).toContain('PROVIDER_ROLE_UNSUPPORTED');
    expect(LIVE_EVENT_TYPES).not.toContain('budget.org_limit');
  });

  it('derives the provider from the catalog', () => {
    expect(catalogEntry('gpt-5.6-terra')).toEqual({ provider: 'openai', id: 'gpt-5.6-terra', label: 'GPT-5.6-Terra' });
    expect(catalogEntry('claude-haiku-5-5')?.provider).toBe('anthropic');
    expect(catalogEntry('gpt-4')).toBeUndefined();
  });

  it('accepts an openai agent config and refuses a mismatched provider-model pair', () => {
    const base = { systemInstructions: 'x', capabilities: [], maxTokensPerRun: null };
    expect(agentConfigInputSchema.safeParse({ ...base, provider: 'openai', model: 'gpt-5.6-terra' }).success).toBe(true);
    const bad = agentConfigInputSchema.safeParse({ ...base, provider: 'anthropic', model: 'gpt-5.6-terra' });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.message).toBe('Unknown model for provider');
  });

  it('gates Codex to planning: no workspace modes; engineering coding roles refused (A-1, UX Q-1)', () => {
    expect(providerSupportsWorkspace('anthropic', 'read')).toBe(true);
    expect(providerSupportsWorkspace('anthropic', 'edit')).toBe(true);
    expect(providerSupportsWorkspace('openai', 'read')).toBe(false);
    expect(providerSupportsWorkspace('openai', 'edit')).toBe(false);
    for (const role of ['FRONTEND', 'BACKEND', 'SECURITY'] as const) expect(isProviderSupportedForRole('openai', role)).toBe(false);
    for (const role of ['CEO', 'BUSINESS_ANALYST', 'PRODUCT_MANAGER', 'UI_UX', 'ENGINEERING_LEAD', 'QA'] as const) {
      expect(isProviderSupportedForRole('openai', role)).toBe(true);
    }
    expect(isProviderSupportedForRole('anthropic', 'FRONTEND')).toBe(true);
  });

  it('drops dollar preview fields and adds the deferral ones', () => {
    for (const gone of ['maxBudgetUsd', 'spentTodayUsd', 'dailyLimitUsd', 'limitSource']) expect(RUN_EVENT_PREVIEW_FIELDS).not.toContain(gone);
    for (const added of ['provider', 'window', 'resetsAt', 'runAfter', 'rateLimited', 'limitType']) expect(RUN_EVENT_PREVIEW_FIELDS).toContain(added);
  });

  it('refuses the removed organization dollar limit (REQ-1)', () => {
    expect(updateOrganizationSettingsBodySchema.safeParse({ dailyCostLimitUsd: '5' }).success).toBe(false);
  });
});

describe('exhaustion rule R1 (REQ-41, AC-31)', () => {
  it('needs a future reset and either 100% or a refusal; allowed_warning at 95% is not exhausted', () => {
    expect(isWindowExhausted({ utilization: 0.95, limited: false, resetsAt: later }, now)).toBe(false);
    expect(isWindowExhausted({ utilization: 0.95, limited: true, resetsAt: later }, now)).toBe(true);
    expect(isWindowExhausted({ utilization: 1, limited: false, resetsAt: later }, now)).toBe(true);
    expect(isWindowExhausted({ utilization: 1.02, limited: false, resetsAt: earlier }, now)).toBe(false);
    expect(isWindowExhausted({ utilization: 1.02, limited: true, resetsAt: now }, now)).toBe(false);
  });

  it('reports the exhausted window that resets last', () => {
    const weekly = new Date('2026-10-14T09:00:00.000Z');
    expect(
      providerExhaustion(
        [
          { window: 'five_hour', utilization: 1, limited: false, resetsAt: later },
          { window: 'seven_day', utilization: 1, limited: true, resetsAt: weekly },
        ],
        now,
      ),
    ).toEqual({ window: 'seven_day', resetsAt: weekly });
    expect(providerExhaustion([{ window: 'five_hour', utilization: 0.4, limited: false, resetsAt: later }], now)).toBeNull();
    expect(providerExhaustion([], now)).toBeNull();
  });
});

describe('deferral timing (REQ-45, REQ-49, AC-33, AC-38)', () => {
  it('waits for the reset plus 5–65 s of jitter', () => {
    expect(deferralRunAfter(later, now, 0).getTime()).toBe(later.getTime() + 5_000);
    const max = deferralRunAfter(later, now, 0.9999999).getTime();
    expect(max).toBeGreaterThan(later.getTime() + 64_000);
    expect(max).toBeLessThanOrEqual(later.getTime() + 65_000);
  });

  it('waits 15 minutes without a reset and clamps to [60 s, 7 d + 1 h]', () => {
    expect(deferralRunAfter(null, now, 0).getTime()).toBe(now.getTime() + 15 * 60_000 + 5_000);
    expect(deferralRunAfter(earlier, now, 0).getTime()).toBe(now.getTime() + USAGE_DEFERRAL.minDelayMs);
    const farReset = new Date(now.getTime() + 30 * 24 * 3_600_000);
    expect(deferralRunAfter(farReset, now, 0).getTime()).toBe(now.getTime() + USAGE_DEFERRAL.maxDelayMs);
  });
});

describe('usage contract (REQ-36, REQ-37)', () => {
  const iso = now.toISOString();
  const totals = { apiEquivalentCostUsd: null, costPartial: false, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 15, runCount: 1 };

  it('parses a usage response with a provider breakdown and null Codex cost, with no limits block', () => {
    const parsed = usageResponseSchema.parse({
      range: 'today',
      from: iso,
      to: iso,
      totals,
      byProject: [],
      byAgent: [],
      byDepartment: [],
      byProvider: [{ provider: 'openai', ...totals }],
      byModel: [{ provider: 'openai', model: 'gpt-5.6-terra', ...totals }],
      transports: ['codex-cli', 'fake'],
      limits: { ignored: true },
    });
    expect(parsed).not.toHaveProperty('limits');
    expect(parsed.byProvider[0]?.apiEquivalentCostUsd).toBeNull();
  });

  it('parses subscription cards: populated, no data, and strips unknown account fields (AC-44)', () => {
    const window = { window: 'five_hour', utilization: 0.42, resetsAt: later.toISOString(), limited: false, limitType: null, status: 'allowed', source: 'event', observedAt: iso, email: 'x@y.z' };
    const parsed = usageSubscriptionsResponseSchema.parse({
      now: iso,
      providers: [
        { provider: 'anthropic', windows: { five_hour: window, seven_day: null }, status: 'allowed', observedAt: iso, exhaustedUntil: null, cliVersion: '2.1.296', plan: 'max' },
        { provider: 'openai', windows: null, status: null, observedAt: null, exhaustedUntil: null, cliVersion: null },
      ],
    });
    expect(parsed.providers[0]).not.toHaveProperty('plan');
    expect(parsed.providers[0]?.windows?.five_hour).not.toHaveProperty('email');
    expect(parsed.providers[1]?.windows).toBeNull();
  });

  it('parses waitingFor and a deferral with an unknown window', () => {
    expect(waitingForSchema.parse({ provider: 'anthropic', window: 'five_hour', resetsAt: iso }).window).toBe('five_hour');
    expect(runDeferralSchema.parse({ provider: 'openai', window: null, resetsAt: null }).window).toBeNull();
    expect(waitingForSchema.safeParse({ provider: 'anthropic', window: 'one_day', resetsAt: iso }).success).toBe(false);
  });
});
