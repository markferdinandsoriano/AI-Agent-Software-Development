import { describe, expect, it } from 'vitest';
import { checkRun, gates, phase5PullRequest, policy, review, sha } from '../../../test/repository-fixtures';
import { blockingCount, checkRoundsByHead, fixRoundsLine, gateExplanations, gateRows, gateRunningLine, gateSummary } from './gates';

describe('gateRows (§3.2)', () => {
  it('always has eight rows in the fixed order with required words, rounds, durations and links', () => {
    const install = checkRun({ step: 'install' });
    const sec = review({ kind: 'security', round: 1, verdict: 'changes_requested' });
    const pr = phase5PullRequest({
      checkRuns: [install],
      reviews: [sec],
      gates: gates({
        install: { checkRunId: install.id },
        lint: { status: 'skipped', required: false, skipReason: 'policy_off', durationMs: null },
        security_review: { status: 'changes_requested', reviewId: sec.id, round: 1 },
        qa_review: { status: 'skipped', required: false, skipReason: 'docs_only', round: null, durationMs: null },
      }),
    });
    const rows = gateRows(pr);
    expect(rows.map((row) => row.label)).toEqual(['Install', 'Build', 'Lint', 'Test', 'Dependency audit', 'Secret scan', 'Security review', 'QA review']);
    expect(rows.map((row) => row.required)).toEqual(['Always required', 'Always required', 'Off by policy', 'Always required', 'Required', 'Always required', 'Required', 'Required']);
    expect(rows[0]).toMatchObject({ round: 'First check', duration: '2 s', checkRun: install });
    expect(rows[2]).toMatchObject({ result: { label: 'Skipped', family: 'skipped' }, round: null, wanted: false });
    expect(rows[6]).toMatchObject({ result: { label: 'Changes requested' }, round: 'Round 1', review: sec });
    expect(rows[7]).toMatchObject({ wanted: true, required: 'Required' });
  });

  it('fills a missing gate as not run, and words not-run gates after a stop as “Didn’t run”', () => {
    const pr = phase5PullRequest({ gates: gates({ build: { status: 'failed' }, lint: { status: 'pending', durationMs: null }, test: { status: 'pending', durationMs: null } }).slice(0, 7) });
    const rows = gateRows(pr);
    expect(rows).toHaveLength(8);
    expect(rows[2]!.result.label).toBe('Didn’t run');
    expect(rows[7]!.result.label).toBe('Not run yet');
  });

  it('names the reviewed commit on scans and reviews after a rebase', () => {
    const rows = gateRows(phase5PullRequest({ headSha: sha('b'), reviewedHeadSha: sha('a') }));
    expect(rows[4]!.round).toBe('First check, commit aaaaaaa');
    expect(rows[6]!.round).toBe('First review, commit aaaaaaa');
    expect(rows[0]!.round).toBe('First check');
  });

  it('counts fix rounds per check head', () => {
    const runs = [checkRun({ headSha: sha('a') }), checkRun({ headSha: sha('b'), trigger: 'remediation', createdAt: '2026-10-10T10:00:00.000Z' }), checkRun({ headSha: sha('c'), trigger: 'rebased', createdAt: '2026-10-10T11:00:00.000Z' })];
    expect([...checkRoundsByHead(runs)]).toEqual([
      [sha('a'), 0],
      [sha('b'), 1],
      [sha('c'), 1],
    ]);
  });
});

describe('gateSummary (§3.2, first match)', () => {
  it('words each case', () => {
    const summary = (overrides: Parameters<typeof phase5PullRequest>[0]) => {
      const pr = phase5PullRequest(overrides);
      const s = gateSummary(pr, gateRows(pr));
      return `${s.lead}${s.rest}`;
    };
    expect(summary({ mergeReady: true })).toBe('Ready to merge — every required gate passed and no blocking defect is open.');
    expect(summary({ mergeReady: true, acceptedGate: { approvalId: sha('1').slice(0, 36), by: null, at: '2026-10-10T09:00:00.000Z', defectCount: 2 } })).toBe(
      'Ready to merge — accepted by an owner or admin with 2 blocking defects.',
    );
    expect(summary({ mergeState: 'awaiting_decision', defectCounts: { open: 3, blockingOpen: 1, openBySeverity: { critical: 0, high: 1, medium: 2, low: 0 }, blockingOpenBySeverity: { critical: 0, high: 1, medium: 0, low: 0 } } })).toBe(
      'Blocked — 1 blocking defect needs an owner or admin decision.',
    );
    expect(summary({ gates: gates({ test: { status: 'timed_out' } }) })).toBe('Blocked — Test timed out. The agent gets one chance to fix a failed check.');
    expect(summary({ gates: gates({ audit: { status: 'error' } }) })).toBe('Blocked — Dependency audit couldn’t run. The task is retried.');
    expect(summary({ mergeState: 'remediating', remediationRounds: 1 })).toBe('Fixing — round 1 of 2.');
    expect(summary({ gates: gates({ qa_review: { status: 'pending' }, lint: { status: 'skipped', required: false, skipReason: 'template_v1' } }) })).toBe(
      'In progress — 7 of 8 required gates passed.',
    );
    expect(summary({ status: 'closed', mergeState: 'closed_failed' })).toBe('Not merged');
  });

  it('words the fix rounds line', () => {
    expect(fixRoundsLine({ gatePolicy: policy(), remediationRounds: 1 })).toBe('Fix rounds used: 1 of 2.');
    expect(fixRoundsLine({ gatePolicy: policy({ maxRemediationRounds: 0 }), remediationRounds: 0 })).toBe('Fix rounds: off (set to 0 in the quality policy).');
    expect(fixRoundsLine({ gatePolicy: null, remediationRounds: 0 })).toBeNull();
  });
});

describe('gateExplanations and the running line (§1.3, §3.2)', () => {
  it('explains skipped, failed, changes-requested and audit rows, and groups what didn’t run', () => {
    const failedBuild = checkRun({ step: 'build', status: 'failed', exitCode: 2, summary: 'tsc failed.' });
    const qa = review({ kind: 'qa', verdict: 'changes_requested', counts: { critical: 0, high: 2, medium: 1, low: 0 } });
    const pr = phase5PullRequest({
      checkRuns: [failedBuild],
      reviews: [qa],
      gates: gates({
        build: { status: 'failed', checkRunId: failedBuild.id },
        lint: { status: 'pending' },
        test: { status: 'pending' },
        audit: { status: 'failed' },
        qa_review: { status: 'changes_requested', reviewId: qa.id },
        security_review: { status: 'skipped', required: false, skipReason: 'policy_off' },
      }),
    });
    const lines = gateExplanations(pr, gateRows(pr), [{ source: 'audit', severity: 'high', blocking: true }]);
    expect(lines.map((line) => [line.label, line.text])).toEqual([
      ['Build', 'Exited with code 2. Details: tsc failed.'],
      ['Dependency audit', '1 advisory at or above high severity in the template’s dependencies. Agents can’t change dependencies, so this needs an owner or admin decision.'],
      ['Security review', 'Turned off in the quality policy when this run started.'],
      ['QA review', '2 blocking findings.'],
      ['', 'Lint and test didn’t run because build failed.'],
    ]);
    expect(lines[3]!.reviewLink).toEqual({ id: qa.id, text: 'See QA review, first review.' });
  });

  it('notes non-blocking secret hits on a passed secret scan, and gates that never ran before a merge', () => {
    const pr = phase5PullRequest({ status: 'merged', mergeState: 'merged', gates: gates({ qa_review: { status: 'pending' } }) });
    const lines = gateExplanations(pr, gateRows(pr), [{ source: 'secrets', severity: 'low', blocking: false }]);
    expect(lines.map((line) => line.text)).toEqual([
      'Passed with 1 low-severity finding, tracked as defects. Nothing at or above high severity was found.',
      'QA review didn’t run before this pull request merged.',
    ]);
  });

  it('says what runs now while the task runs', () => {
    const running = (overrides: Parameters<typeof phase5PullRequest>[0]) => {
      const pr = phase5PullRequest({ checkRuns: [checkRun()], ...overrides });
      return gateRunningLine(pr, gateRows(pr), true);
    };
    expect(running({ gates: gates({ lint: { status: 'pending' }, test: { status: 'pending' } }) })).toBe('Lint is running.');
    expect(running({ gates: gates({ audit: { status: 'pending' } }) })).toBe('The dependency audit is running.');
    expect(running({ gates: gates({ secrets: { status: 'pending' } }) })).toBe('Recording the secret scan.');
    expect(running({ gates: gates({ security_review: { status: 'pending' }, qa_review: { status: 'pending' } }) })).toBe('The Security and QA reviews are running.');
    expect(running({ mergeState: 'remediating' })).toBe('The Backend Developer agent is fixing 0 defects.');
    expect(running({ checkRuns: [], gates: gates(Object.fromEntries(['install', 'build', 'lint', 'test', 'audit', 'secrets', 'security_review', 'qa_review'].map((g) => [g, { status: 'pending' }]))) })).toBe(
      'Checks are starting.',
    );
    const pr = phase5PullRequest();
    expect(gateRunningLine(pr, gateRows(pr), false)).toBeNull();
  });

  it('counts blocking findings from a review’s counts and the snapshot', () => {
    expect(blockingCount({ critical: 1, high: 2, medium: 3, low: 4 }, 'high')).toBe(3);
    expect(blockingCount({ critical: 1, high: 2, medium: 3, low: 4 }, undefined)).toBe(0);
  });
});
