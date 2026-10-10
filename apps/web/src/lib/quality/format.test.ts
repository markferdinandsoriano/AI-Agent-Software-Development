import { describe, expect, it } from 'vitest';
import {
  blockScope,
  categoryWord,
  coverageWord,
  defectSourceWord,
  defectStatusBadge,
  gateLabel,
  gateResult,
  gateShort,
  gateStateText,
  orderGates,
  plural,
  roundLabel,
  runPurposeWord,
  secretLocation,
  secretRuleWord,
  severityBadge,
  sortDefects,
  stopReasonSentence,
  unreviewedNotice,
  verdictBadge,
} from './format';

describe('gate vocabulary (§1.1)', () => {
  it('names the eight gates in the fixed order, with phone short words', () => {
    expect(gateLabel('audit')).toBe('Dependency audit');
    expect(gateLabel('secrets')).toBe('Secret scan');
    expect(gateLabel('security_review')).toBe('Security review');
    expect(gateShort('qa_review')).toBe('QA');
    expect(gateShort('audit')).toBe('Audit');
    expect(gateLabel('mystery')).toBe('mystery');
  });

  it('orders gates by the fixed order and appends unknown ones', () => {
    const ordered = orderGates([{ gate: 'qa_review' }, { gate: 'zzz' as never }, { gate: 'install' }, { gate: 'lint' }]);
    expect(ordered.map((g) => g.gate)).toEqual(['install', 'lint', 'qa_review', 'zzz']);
  });
});

describe('severity and blocking (§1.2)', () => {
  it('carries a word and a variant', () => {
    expect(severityBadge('critical')).toEqual({ label: 'Critical', variant: 'destructive' });
    expect(severityBadge('high')).toEqual({ label: 'High', variant: 'warning' });
    expect(severityBadge('medium')).toEqual({ label: 'Medium', variant: 'outline' });
    expect(severityBadge('low')).toEqual({ label: 'Low', variant: 'neutral' });
    expect(severityBadge('odd')).toEqual({ label: 'odd', variant: 'neutral' });
    expect(blockScope('high')).toBe('high severity');
  });

  it('sorts defects critical first, blocking first within a severity, then newest', () => {
    const rows = [
      { id: 'a', severity: 'low' as const, blocking: false, createdAt: '2026-10-10T09:00:00Z' },
      { id: 'b', severity: 'high' as const, blocking: false, createdAt: '2026-10-10T09:00:00Z' },
      { id: 'c', severity: 'high' as const, blocking: true, createdAt: '2026-10-10T08:00:00Z' },
      { id: 'd', severity: 'critical' as const, blocking: true, createdAt: '2026-10-10T07:00:00Z' },
    ];
    expect(sortDefects(rows).map((r) => r.id)).toEqual(['d', 'c', 'b', 'a']);
  });
});

describe('gate result (§1.3)', () => {
  const base = { required: true, round: null, checkRunId: null, reviewId: null, durationMs: null, skipReason: null } as const;

  it('keeps skipped and not-run apart', () => {
    expect(gateResult({ ...base, gate: 'lint', status: 'skipped', required: false, skipReason: 'policy_off' }, { prStatus: 'open' })).toEqual({
      label: 'Skipped',
      variant: 'neutral',
      family: 'skipped',
    });
    expect(gateResult({ ...base, gate: 'lint', status: 'pending' }, { prStatus: 'open' })).toEqual({ label: 'Not run yet', variant: 'outline', family: 'not_run' });
    expect(gateResult({ ...base, gate: 'lint', status: 'pending' }, { prStatus: 'merged' })).toEqual({ label: 'Didn’t run', variant: 'outline', family: 'not_run' });
    expect(gateResult({ ...base, gate: 'test', status: 'pending' }, { prStatus: 'open', stoppedBy: 'build' })).toEqual({
      label: 'Didn’t run',
      variant: 'outline',
      family: 'not_run',
    });
  });

  it('words the other statuses', () => {
    expect(gateResult({ ...base, gate: 'test', status: 'error' }, { prStatus: 'open' }).label).toBe('Couldn’t run');
    expect(gateResult({ ...base, gate: 'qa_review', status: 'changes_requested' }, { prStatus: 'open' })).toMatchObject({ label: 'Changes requested', variant: 'destructive' });
    expect(gateResult({ ...base, gate: 'test', status: 'weird' as never }, { prStatus: 'open' })).toMatchObject({ label: 'weird', variant: 'neutral' });
  });
});

describe('other vocabularies', () => {
  it('words review verdicts, defect statuses and sources', () => {
    expect(verdictBadge('error')).toEqual({ label: 'Couldn’t complete', variant: 'warning' });
    expect(defectStatusBadge('wont_fix')).toEqual({ label: 'Won’t fix', variant: 'neutral' });
    expect(defectSourceWord('secrets')).toBe('Secret scan');
    expect(defectSourceWord('audit')).toBe('Dependency audit');
  });

  it('words categories, with the audit fallback and the prompt-injection plain word', () => {
    expect(categoryWord('prompt_injection')).toBe('Instructions aimed at reviewers');
    expect(categoryWord('failing_behaviour')).toBe('Behaviour doesn’t match the criteria');
    expect(categoryWord('dependency', 'audit')).toBe('Vulnerable dependency');
    expect(categoryWord('', 'audit')).toBe('Vulnerable dependency');
    expect(categoryWord('something_new')).toBe('something_new');
  });

  it('words secret rules and locations, never a value', () => {
    expect(secretRuleWord('github_token')).toBe('GitHub token');
    expect(secretRuleWord('github_fine_grained_token')).toBe('GitHub token');
    expect(secretRuleWord('credential_assignment')).toBe('Credential-like value');
    expect(secretRuleWord('new_rule')).toBe('new_rule');
    expect(secretLocation('agent:summary')).toBe('the agent’s summary');
    expect(secretLocation('agent:remediation_note')).toBe('the agent’s fix-round note');
    expect(secretLocation('src/a.ts', 4)).toBe('src/a.ts, line 4');
  });

  it('words gate states, purposes, rounds and coverage', () => {
    expect(gateStateText('awaiting_decision')).toBe('Quality gate: waiting for a decision');
    expect(gateStateText('not_applicable')).toBeNull();
    expect(runPurposeWord('security_review')).toBe('Security review');
    expect(runPurposeWord('task')).toBeNull();
    expect(roundLabel(0)).toBe('First review');
    expect(roundLabel(2)).toBe('Round 2');
    expect(coverageWord('not_testable')).toBe('Can’t be tested automatically');
    expect(plural(1, 'defect', 'defects')).toBe('1 defect');
  });

  it('explains why a quality gate stopped', () => {
    expect(stopReasonSentence({ stoppedBecause: 'rounds_exhausted', rounds: 2, maxRounds: 2, count: 3, role: 'BACKEND' })).toEqual({
      lead: 'The fix rounds ran out.',
      rest: 'The Backend Developer agent used 2 of 2 fix rounds, and 3 blocking defects are still open.',
    });
    expect(stopReasonSentence({ stoppedBecause: 'rounds_exhausted', rounds: 0, maxRounds: 0, count: 1, role: 'BACKEND' })).toEqual({
      lead: 'Fix rounds are off.',
      rest: 'The quality policy allows 0 fix rounds, so 1 blocking defect comes straight to you.',
    });
    expect(stopReasonSentence({ stoppedBecause: 'not_remediable', rounds: 0, maxRounds: 2, count: 1, role: 'BACKEND' }).lead).toBe('An agent can’t fix this.');
    expect(stopReasonSentence({ stoppedBecause: 'time_exhausted', rounds: 1, maxRounds: 2, count: 1, role: 'BACKEND' })).toEqual({
      lead: 'Time ran out.',
      rest: 'Too little of the run’s time limit was left for another fix round and its reviews, so 1 blocking defect is still open.',
    });
    expect(stopReasonSentence({ stoppedBecause: 'org_budget', rounds: 0, maxRounds: 2, count: 2, role: 'BACKEND' }).rest).toBe('before a fix round, so 2 blocking defects are still open.');
  });

  it('never says “0 blocking defects are still open” when time ran out before any defect', () => {
    expect(stopReasonSentence({ stoppedBecause: 'time_exhausted', rounds: 0, maxRounds: 2, count: 0, role: 'BACKEND' })).toEqual({
      lead: 'Time ran out.',
      rest: 'Too little of the run’s time limit was left to review the change.',
    });
  });
});

describe('unreviewedNotice (R3: time ran out before the reviews)', () => {
  const gates = (security: string, qa: string) => [
    { gate: 'install' as const, status: 'passed' as const },
    { gate: 'security_review' as const, status: security as never },
    { gate: 'qa_review' as const, status: qa as never },
  ];
  it('says plainly that both reviews did not run and the merge is unreviewed', () => {
    expect(unreviewedNotice({ stoppedBecause: 'time_exhausted', gates: gates('pending', 'pending') })).toBe(
      'The Security and QA reviews did not run on this change. Accepting merges it unreviewed.',
    );
  });
  it('names a review that did not finish, and one that did not run', () => {
    expect(unreviewedNotice({ stoppedBecause: 'time_exhausted', gates: gates('timed_out', 'error') })).toBe(
      'The Security and QA reviews did not finish on this change. Accepting merges it unreviewed.',
    );
    expect(unreviewedNotice({ stoppedBecause: 'time_exhausted', gates: gates('pending', 'timed_out') })).toBe(
      'The Security review did not run and the QA review did not finish on this change. Accepting merges it unreviewed.',
    );
  });
  it('says which review is missing when the other one ran', () => {
    expect(unreviewedNotice({ stoppedBecause: 'time_exhausted', gates: gates('changes_requested', 'pending') })).toBe(
      'The QA review did not run on this change. Accepting merges it without a QA review.',
    );
    expect(unreviewedNotice({ stoppedBecause: 'time_exhausted', gates: gates('skipped', 'pending') })).toBe(
      'The QA review did not run on this change. Accepting merges it unreviewed.',
    );
  });
  it('is null when the reviews ran, were turned off, or the gate stopped for another reason', () => {
    expect(unreviewedNotice({ stoppedBecause: 'time_exhausted', gates: gates('changes_requested', 'passed') })).toBeNull();
    expect(unreviewedNotice({ stoppedBecause: 'time_exhausted', gates: gates('skipped', 'skipped') })).toBeNull();
    expect(unreviewedNotice({ stoppedBecause: 'rounds_exhausted', gates: gates('pending', 'pending') })).toBeNull();
  });
});
