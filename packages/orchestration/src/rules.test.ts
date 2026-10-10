import { describe, expect, it } from 'vitest';
import { Prisma } from '@aico/database';
import { backoffMs } from './backoff.ts';
import { budgetState, checkPostCall, checkPreCall, effectiveDailyLimit, orgLimitReached, runBudgetUsd } from './budget.ts';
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

  it('bounds the transport cap by what the organization limit leaves (REQ-18)', () => {
    const base = { spentTodayUsd: D('0.25'), dailyLimitUsd: D('1.00'), defaultRunBudgetUsd: '0.50' };
    expect(runBudgetUsd({ ...base, orgRemainingUsd: D('0.1') })).toBe('0.100000');
    expect(runBudgetUsd({ ...base, orgRemainingUsd: D('5') })).toBe('0.750000');
    expect(runBudgetUsd({ ...base, orgRemainingUsd: null })).toBe('0.750000');
    expect(runBudgetUsd({ ...base, orgRemainingUsd: D('-1') })).toBe('0.000000');
  });

  it('blocks before the call when the organization spend reached its limit, never without a limit', () => {
    expect(orgLimitReached(D('10'), D('10.00'))).toBe(true);
    expect(orgLimitReached(D('9.999999'), D('10.00'))).toBe(false);
    expect(orgLimitReached(D('1000'), null)).toBe(false);
    expect(orgLimitReached(D('10'), D('10'))).toBe(true);
    expect(orgLimitReached(D('9'), null)).toBe(false);
  });

  it('classifies spend against a limit as ok, near (80%) or over', () => {
    expect(budgetState(D('0'), D('5'))).toBe('ok');
    expect(budgetState(D('3.999999'), D('5'))).toBe('ok');
    expect(budgetState(D('4'), D('5'))).toBe('near');
    expect(budgetState(D('5'), D('5'))).toBe('over');
    expect(budgetState(D('100'), null)).toBe('ok');
    expect(budgetState(D('0'), D('0'))).toBe('over');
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

  it('assigns an agent per planning role, merges precedence edges and blocks later-phase roles (REQ-6, REQ-7)', () => {
    const plan = planDelegations(
      [
        delegation('plan', 'ENGINEERING_LEAD'),
        delegation('backlog', 'PRODUCT_MANAGER'),
        delegation('req', 'BUSINESS_ANALYST'),
        delegation('ui', 'FRONTEND', ['plan']),
        delegation('qa', 'QA'),
        delegation('design', 'UI_UX'),
      ],
      { BUSINESS_ANALYST: 'ba-1', PRODUCT_MANAGER: 'pm-1', ENGINEERING_LEAD: 'el-1' },
    );
    expect(plan).toEqual([
      expect.objectContaining({ key: 'plan', assigneeAgentId: 'el-1', status: 'pending', outputSchemaId: 'engineering_lead.technical_plan', dependsOn: ['req', 'backlog'] }),
      expect.objectContaining({ key: 'backlog', assigneeAgentId: 'pm-1', status: 'pending', outputSchemaId: 'product_manager.backlog', dependsOn: ['req'] }),
      expect.objectContaining({ key: 'req', assigneeAgentId: 'ba-1', status: 'pending', blockedReason: null, outputSchemaId: 'business_analyst.requirements', dependsOn: [] }),
      // Phase 4: engineering roles are runnable (here without an eligible agent); the CEO plan rule refuses them anyway.
      expect.objectContaining({ key: 'ui', assigneeAgentId: null, status: 'blocked', blockedReason: 'no_eligible_agent', outputSchemaId: 'engineer.code_change', dependsOn: ['plan'] }),
      // Phase 5: QA is runnable too (here without an eligible agent).
      expect.objectContaining({ key: 'qa', status: 'blocked', blockedReason: 'no_eligible_agent', outputSchemaId: 'engineer.code_change' }),
      expect.objectContaining({ key: 'design', status: 'blocked', blockedReason: 'no_eligible_agent' }),
    ]);
    expect(plan.some((p) => p.blockedReason === 'role_not_runnable_until_phase_3')).toBe(false);
  });

  it('blocks planning work when no eligible agent of that role exists', () => {
    expect(planDelegations([delegation('backlog', 'PRODUCT_MANAGER')], { BUSINESS_ANALYST: 'ba-1' })[0]).toMatchObject({
      status: 'blocked',
      blockedReason: 'no_eligible_agent',
    });
    expect(planDelegations([delegation('req', 'BUSINESS_ANALYST')], {})[0]).toMatchObject({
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

  it('completes when runnable work succeeded and the rest awaits later phases (REQ-12)', () => {
    expect(deriveProjectStatus([t('succeeded'), t('blocked', 'role_not_runnable_until_phase_3')])).toBe('completed');
    expect(
      deriveProjectStatus([t('succeeded'), t('blocked', 'role_not_runnable_until_phase_4'), t('blocked', 'role_not_runnable_until_phase_5')]),
    ).toBe('completed');
    expect(deriveProjectStatus([t('succeeded'), t('blocked', 'no_eligible_agent')])).toBe('failed');
  });

  it('stays active while delegated tasks await plan approval', () => {
    expect(deriveProjectStatus([t('succeeded'), t('awaiting_approval')])).toBe('active');
  });

  it('completes when the plan was rejected (tasks cancelled with plan_rejected)', () => {
    expect(deriveProjectStatus([t('succeeded'), t('cancelled', 'plan_rejected'), t('blocked', 'role_not_runnable_until_phase_3')])).toBe('completed');
    expect(deriveProjectStatus([t('succeeded'), t('cancelled')])).toBe('failed');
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
    expect(canTransitionTask('cancelled', 'queued')).toBe(false);
    expect(() => assertTaskTransition('failed', 'succeeded')).toThrow(/failed → succeeded/);
  });

  it('allows the 2B transitions: approval, retry and reopening dependents', () => {
    expect(canTransitionTask('awaiting_approval', 'pending')).toBe(true);
    expect(canTransitionTask('awaiting_approval', 'cancelled')).toBe(true);
    expect(canTransitionTask('awaiting_approval', 'queued')).toBe(false);
    expect(canTransitionTask('failed', 'queued')).toBe(true);
    expect(canTransitionTask('blocked', 'queued')).toBe(true);
    expect(canTransitionTask('blocked', 'pending')).toBe(true);
    expect(canTransitionTask('failed', 'pending')).toBe(false);
    expect(canTransitionTask('succeeded', 'queued')).toBe(false);
  });
});
