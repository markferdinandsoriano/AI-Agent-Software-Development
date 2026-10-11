import { describe, expect, it } from 'vitest';
import { Prisma } from '@aico/database';
import { backoffMs } from './backoff.ts';
import { checkPostCall, checkPreCall, effectiveDailyLimit, runBudgetUsd } from './budget.ts';
import { planDelegations } from './delegation.ts';
import { deriveProjectStatus } from './project-status.ts';
import { assertTaskTransition, canTransitionTask } from './state-machine.ts';

const D = (value: string) => new Prisma.Decimal(value);

describe('backoffMs', () => {
  it('is min(2^attempt × 5 s, 5 min)', () => {
    expect([1, 2, 3, 4, 5, 6, 10].map(backoffMs)).toEqual([10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000]);
  });
});

describe('budget checks', () => {
  it('blocks before the call when today’s spend has reached the limit (>=)', () => {
    expect(checkPreCall({ spentTodayUsd: D('1.00'), dailyLimitUsd: D('1.00') })).toBe('daily_cost_limit');
    expect(checkPreCall({ spentTodayUsd: D('0.999999'), dailyLimitUsd: D('1.00') })).toBeNull();
    expect(checkPreCall({ spentTodayUsd: D('99'), dailyLimitUsd: null })).toBeNull();
    expect(effectiveDailyLimit(null, '5.00')?.toFixed(2)).toBe('5.00');
    expect(effectiveDailyLimit(D('2'), '5.00')?.toFixed(2)).toBe('2.00');
  });

  it('flags a run over its token limit or a day pushed over its cost limit', () => {
    const base = { runTokens: 100, maxTokensPerRun: 100, spentTodayUsd: D('1.00'), dailyLimitUsd: D('1.00') };
    expect(checkPostCall(base)).toBeNull();
    expect(checkPostCall({ ...base, runTokens: 101 })).toBe('max_tokens_per_run');
    expect(checkPostCall({ ...base, spentTodayUsd: D('1.000001') })).toBe('daily_cost_limit');
    expect(checkPostCall({ runTokens: 10 ** 9, maxTokensPerRun: null, spentTodayUsd: D('5'), dailyLimitUsd: null })).toBeNull();
  });

  it('caps the transport at the remaining daily budget, or the default when there is no limit', () => {
    expect(runBudgetUsd({ spentTodayUsd: D('0.25'), dailyLimitUsd: D('1.00'), defaultRunBudgetUsd: '0.50' })).toBe('0.750000');
    expect(runBudgetUsd({ spentTodayUsd: D('0.25'), dailyLimitUsd: null, defaultRunBudgetUsd: '0.50' })).toBe('0.500000');
    // Without an agent limit, the worker default daily limit still bounds the cap.
    expect(
      runBudgetUsd({ spentTodayUsd: D('4.80'), dailyLimitUsd: null, defaultRunBudgetUsd: '0.50', defaultDailyLimitUsd: '5.00' }),
    ).toBe('0.200000');
    // Decimal, not float: 0.3 - 0.1 is exactly 0.2.
    expect(runBudgetUsd({ spentTodayUsd: D('0.1'), dailyLimitUsd: D('0.3'), defaultRunBudgetUsd: '0.50' })).toBe('0.200000');
  });
});

describe('planDelegations', () => {
  const delegation = (key: string, role: string, dependsOn: string[] = []) => ({
    key,
    role: role as 'BUSINESS_ANALYST',
    title: key,
    objective: 'o',
    acceptanceCriteria: ['c'],
    dependsOn,
  });

  it('assigns the BA, blocks non-runnable roles, and keeps dependency keys', () => {
    const plan = planDelegations([delegation('req', 'BUSINESS_ANALYST'), delegation('backlog', 'PRODUCT_MANAGER', ['req'])], {
      businessAnalystAgentId: 'ba-1',
    });
    expect(plan).toEqual([
      expect.objectContaining({ key: 'req', assigneeAgentId: 'ba-1', status: 'pending', blockedReason: null, outputSchemaId: 'business_analyst.requirements' }),
      expect.objectContaining({
        key: 'backlog',
        assigneeAgentId: null,
        status: 'blocked',
        blockedReason: 'role_not_runnable_until_phase_3',
        outputSchemaId: null,
        dependsOn: ['req'],
      }),
    ]);
  });

  it('blocks BA work when no eligible BA agent exists', () => {
    expect(planDelegations([delegation('req', 'BUSINESS_ANALYST')], { businessAnalystAgentId: null })[0]).toMatchObject({
      status: 'blocked',
      blockedReason: 'no_eligible_agent',
    });
  });
});

describe('deriveProjectStatus', () => {
  const t = (status: string, blockedReason: string | null = null) => ({ status, blockedReason }) as Parameters<typeof deriveProjectStatus>[0][number];

  it('stays active while any task is not terminal', () => {
    expect(deriveProjectStatus([t('succeeded'), t('queued')])).toBe('active');
  });

  it('completes when runnable work succeeded and the rest awaits later phases', () => {
    expect(deriveProjectStatus([t('succeeded'), t('blocked', 'role_not_runnable_until_phase_3')])).toBe('completed');
  });

  it('fails when any task failed or is blocked for another reason', () => {
    expect(deriveProjectStatus([t('succeeded'), t('failed')])).toBe('failed');
    expect(deriveProjectStatus([t('succeeded'), t('blocked', 'budget_exceeded')])).toBe('failed');
    expect(deriveProjectStatus([t('blocked', 'agent_unavailable')])).toBe('failed');
  });
});

describe('task state machine', () => {
  it('allows the 2A transitions and nothing out of a terminal state', () => {
    expect(canTransitionTask('pending', 'queued')).toBe(true);
    expect(canTransitionTask('queued', 'running')).toBe(true);
    expect(canTransitionTask('running', 'succeeded')).toBe(true);
    expect(canTransitionTask('running', 'queued')).toBe(true);
    expect(canTransitionTask('succeeded', 'running')).toBe(false);
    expect(canTransitionTask('blocked', 'queued')).toBe(false);
    expect(() => assertTaskTransition('failed', 'succeeded')).toThrow(/failed → succeeded/);
  });
});
