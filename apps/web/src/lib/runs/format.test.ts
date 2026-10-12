import { describe, expect, it } from 'vitest';
import { describeRunEvent, formatElapsed } from './format';

const e = (type: string, payload: Record<string, unknown> = {}) => ({ type, payload });

describe('describeRunEvent: Phase 5 (§13.3)', () => {
  it('words the quality-gate events from ids, counts and codes only', () => {
    expect(describeRunEvent(e('secrets.scanned', { hits: 0, blockingHits: 0 }), 'Bo')).toBe('Secret scan: nothing found.');
    expect(describeRunEvent(e('secrets.scanned', { hits: 2, blockingHits: 0 }), 'Bo')).toBe('Secret scan: 2 low-severity findings, tracked as defects.');
    expect(describeRunEvent(e('secrets.scanned', { hits: 1, blockingHits: 1 }), 'Bo')).toBe('Secret scan blocked the change: 1 possible secret. Nothing was pushed.');
    expect(describeRunEvent(e('audit.finished', { status: 'passed', cached: false, stale: false }), 'Bo')).toBe('Dependency audit passed.');
    expect(describeRunEvent(e('audit.finished', { status: 'failed', blockingAdvisoryCount: 2, stale: true }), 'Bo')).toBe('Dependency audit found 2 blocking advisories (saved result).');
    expect(describeRunEvent(e('audit.finished', { status: 'error' }), 'Bo')).toBe('Dependency audit couldn’t run.');
    expect(describeRunEvent(e('review.started', { purpose: 'qa_review', round: 1 }), 'Bo')).toBe('QA review started (round 1).');
    expect(describeRunEvent(e('review.started', { purpose: 'security_review', round: 0 }), 'Bo')).toBe('Security review started (first review).');
    expect(describeRunEvent(e('review.finished', { purpose: 'security_review', verdict: 'passed' }), 'Bo')).toBe('Security review: passed.');
    expect(describeRunEvent(e('review.finished', { purpose: 'qa_review', verdict: 'changes_requested', counts: { critical: 0, high: 2, medium: 1, low: 0 } }), 'Bo')).toBe(
      'QA review: changes requested, 3 findings.',
    );
    expect(describeRunEvent(e('review.finished', { purpose: 'qa_review', verdict: 'error' }), 'Bo')).toBe('QA review: output invalid.');
    expect(describeRunEvent(e('defects.recorded', { defectCount: 3, fixedCount: 1 }), 'Bo')).toBe('3 defects recorded; 1 earlier defect reported fixed.');
    expect(describeRunEvent(e('defects.recorded', { defectCount: 1, fixedCount: 0 }), 'Bo')).toBe('1 defect recorded.');
    expect(describeRunEvent(e('remediation.started', { round: 1, defectCount: 2 }), 'Bo')).toBe('Fix round 1 started for 2 defects.');
    expect(describeRunEvent(e('gate.decided', { defectCount: 4 }), 'Bo')).toBe('Waiting for an owner or admin decision: 4 blocking defects.');
    expect(describeRunEvent(e('diff.rejected', { reasons: [{ code: 'secret_detected', path: 'a.ts', line: 3, ruleId: 'npm_token' }] }), 'Bo')).toContain(
      'it contains what looks like a secret (npm token) in a.ts, line 3. The value isn’t stored or shown',
    );
  });
});

describe('describeRunEvent', () => {
  it('words each event type from the preview fields only', () => {
    expect(describeRunEvent(e('run.started', { attempt: 2 }), 'Bea')).toBe('Run started (attempt 2).');
    expect(describeRunEvent(e('model.call', { model: 'claude-haiku-5-5' }), 'Bea')).toBe('Model call sent to claude-haiku-5-5.');
    expect(describeRunEvent(e('model.call'), 'Bea')).toBe('Model call sent.');
    expect(describeRunEvent(e('model.result', { usage: { inputTokens: 1200, outputTokens: 350 }, costUsd: '0.004200' }), 'Bea')).toBe(
      'Model call finished: 1,200 in / 350 out, API-equivalent $0.004200.',
    );
    expect(describeRunEvent(e('model.result', { error: { category: 'aborted', message: 'x' }, costUnknown: true }), 'Bea')).toBe(
      'Model call stopped mid-way because the project was cancelled. Its cost isn’t known and isn’t included.',
    );
    expect(describeRunEvent(e('model.result', { error: { category: 'timeout', message: 'x' } }), 'Bea')).toBe(
      'Model call failed. The run took too long and was stopped.',
    );
    expect(describeRunEvent(e('model.result', { error: { category: 'weird' } }), 'Bea')).toBe('Model call failed.');
    expect(describeRunEvent(e('output.validated'), 'Bea')).toBe('Output accepted: it matches the required format.');
    expect(describeRunEvent(e('output.rejected', { issueCount: 3 }), 'Bea')).toBe('Output didn’t match the required format (3 problems).');
    expect(describeRunEvent(e('output.rejected', { issueCount: 1 }), 'Bea')).toBe('Output didn’t match the required format (1 problem).');
    expect(describeRunEvent(e('output.rejected'), 'Bea')).toBe('Output didn’t match the required format.');
    expect(describeRunEvent(e('budget.blocked', { scope: 'organization' }), 'Bea')).toBe('Not run: the organization had reached its daily cost limit.');
    expect(describeRunEvent(e('budget.blocked', { scope: 'agent' }), 'Bea')).toBe('Not run: Bea reached a run limit.');
    // Phase 7 ux §7.4: a deferral waits, and the rate-limit signal stops the call without calling it a failure.
    const later = new Date(Date.now() + 3 * 86_400_000);
    later.setUTCHours(14, 0, 0, 0);
    const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(later);
    expect(describeRunEvent(e('run.deferred', { provider: 'anthropic', window: 'five_hour', resetsAt: later.toISOString() }), 'Bea')).toBe(
      `Waiting for the Claude 5-hour window: it resets at ${weekday} 14:00 UTC.`,
    );
    expect(describeRunEvent(e('run.deferred', { provider: 'openai' }), 'Bea')).toBe('Waiting for the Codex usage window to reset.');
    expect(describeRunEvent(e('model.result', { rateLimited: true, provider: 'openai', window: 'seven_day' }), 'Bea')).toBe(
      'Model call stopped: Codex reported its usage limit as reached.',
    );
    expect(describeRunEvent(e('run.finished', { status: 'budget_exceeded' }), 'Bea')).toBe('Run finished: run limit reached.');
    expect(describeRunEvent(e('tool.call'), 'Bea')).toBe('tool.call');
  });
  it('words the pre-call token check and a saved document', () => {
    expect(
      describeRunEvent(e('budget.blocked', { phase: 'pre', scope: 'agent', reason: 'max_tokens_per_run', estimatedTokens: 52000, maxTokensPerRun: 20000 }), 'Bea'),
    ).toBe('Stopped before calling the model: the prompt (~52,000 tokens) exceeds this agent’s per-run token limit (20,000).');
    expect(describeRunEvent(e('budget.blocked', { phase: 'pre', reason: 'max_tokens_per_run' }), 'Bea')).toBe(
      'Stopped before calling the model: the prompt exceeds this agent’s per-run token limit.',
    );
    expect(describeRunEvent(e('artifact.created', { kind: 'backlog', version: 1, sizeBytes: 10 }), 'Bea')).toBe('Document saved: Backlog, version 1.');
    expect(describeRunEvent(e('artifact.created'), 'Bea')).toBe('Document saved.');
  });
});

describe('describeRunEvent: engineering runs (Phase 4 ux §10)', () => {
  const d = (type: string, payload: Record<string, unknown>) => describeRunEvent({ type, payload }, 'Fern Frontend');
  const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  it('words each step of a coding run from ids, shas and counts', () => {
    expect(d('workspace.prepared', { baseSha: sha, baseBranch: 'main' })).toBe('Workspace prepared from main at commit a1b2c3d.');
    expect(d('workspace.prepared', { baseSha: sha })).toBe('Workspace prepared from the target branch at commit a1b2c3d.');
    expect(d('workspace.prepared', {})).toBe('Workspace prepared.');
    expect(d('diff.rejected', { reasons: [{ code: 'protected_path', path: 'package.json' }], second: false })).toBe(
      'Change rejected before commit: it changed a protected file (package.json). Agents can’t change CI, dependency or agent-configuration files. The agent gets one chance to fix it.',
    );
    expect(d('diff.rejected', { reasons: [{ code: 'empty_diff' }, { code: 'weird' }], second: true })).toBe(
      'Change rejected again: it didn’t change any file; it broke a change rule.',
    );
    expect(d('commit.created', { sha, fileCount: 2 })).toBe('Committed 2 files as a1b2c3d.');
    expect(d('commit.created', { sha, fileCount: 1 })).toBe('Committed 1 file as a1b2c3d.');
    expect(d('check.finished', { step: 'build', status: 'passed', durationMs: 42_000 })).toBe('Build passed in 42 s.');
    expect(d('check.finished', { step: 'test', status: 'timed_out', durationMs: 300_000 })).toBe('Test timed out in 5 min 0 s.');
    expect(d('check.finished', { step: 'install', status: 'error' })).toBe('Install couldn’t run.');
    expect(d('pr.opened', { number: 4 })).toBe('Pull request #4 opened.');
    expect(d('merge.finished', { mergedSha: sha, alreadyMerged: false, baseBranch: 'aico/shop' })).toBe('Merged into aico/shop as a1b2c3d.');
    expect(d('merge.finished', { mergedSha: sha, alreadyMerged: true, baseBranch: 'main' })).toBe('Already merged into main as a1b2c3d; recorded.');
    expect(d('merge.conflict', { number: 4, baseBranch: 'main' })).toBe('Couldn’t update the branch with main: it conflicts. The pull request was closed.');
  });
  it('appends permission denials to a model result as a footprint', () => {
    expect(d('model.result', { usage: { inputTokens: 10, outputTokens: 5 }, costUsd: '0.020000', permissionDenials: 2 })).toBe(
      'Model call finished: 10 in / 5 out, API-equivalent $0.020000. The agent tried to reach 2 files outside its workspace and was refused.',
    );
    expect(d('model.result', { costUsd: '0.020000', permissionDenials: 0 })).toBe('Model call finished: API-equivalent $0.020000.');
  });
  it('never renders a SHA that isn’t hexadecimal', () => {
    expect(d('workspace.prepared', { baseSha: '<script>' })).toBe('Workspace prepared.');
  });
});

describe('formatElapsed', () => {
  const start = '2026-10-10T09:00:00.000Z';
  it('shows whole minutes only', () => {
    expect(formatElapsed(start, Date.parse('2026-10-10T09:00:59.000Z'))).toBe('under 1 min');
    expect(formatElapsed(start, Date.parse('2026-10-10T09:07:30.000Z'))).toBe('7 min');
    expect(formatElapsed(start, Date.parse('2026-10-10T11:05:00.000Z'))).toBe('2 h 5 min');
    expect(formatElapsed(start, Date.parse('2026-10-10T08:00:00.000Z'))).toBe('under 1 min');
  });
});

describe('describeRunEvent: Phase 6 release runs (ux §13.2)', () => {
  const sha = 'abcdef1234567890abcdef1234567890abcdef12';
  it('words each release event from preview fields, the first clause when fields are missing', () => {
    expect(describeRunEvent({ type: 'release.cut', payload: { tag: 'v0.1.0-rc.1', commitSha: sha, entryCount: 3 } }, 'Lead')).toBe(
      'Cut v0.1.0-rc.1 at commit abcdef1 (3 changelog entries).',
    );
    expect(describeRunEvent({ type: 'release.cut', payload: {} }, 'Lead')).toBe('Cut a release candidate.');
    expect(describeRunEvent({ type: 'release.checks_finished', payload: { status: 'passed' } }, 'Lead')).toBe('Release checks passed.');
    expect(describeRunEvent({ type: 'release.checks_finished', payload: { status: 'failed', step: 'build' } }, 'Lead')).toBe('Release checks failed at Build.');
    expect(describeRunEvent({ type: 'release.packaged', payload: { sizeBytes: 42 * 1024 * 1024 } }, 'Lead')).toBe('Release image built (42 MB).');
    expect(describeRunEvent({ type: 'deployment.started', payload: { action: 'deploy', environment: 'staging' } }, 'Lead')).toBe('Deploy on staging started.');
    expect(describeRunEvent({ type: 'deployment.switched', payload: { environment: 'production', tag: 'v0.1.0' } }, 'Lead')).toBe('Production switched to v0.1.0.');
    expect(describeRunEvent({ type: 'deployment.finished', payload: { action: 'rollback', environment: 'production', status: 'succeeded' } }, 'Lead')).toBe(
      'Roll back on production: succeeded.',
    );
    expect(describeRunEvent({ type: 'release.verified', payload: { verdict: 'risk' } }, 'Lead')).toBe('Verified: open findings.');
    expect(describeRunEvent({ type: 'release.fix_round', payload: { fixRound: 1, taskCount: 2, defectCount: 3 } }, 'Lead')).toBe('Fix round 1: 2 fix tasks for 3 defects.');
    expect(describeRunEvent({ type: 'release.released', payload: { tag: 'v0.1.0' } }, 'Lead')).toBe('Released v0.1.0.');
    expect(describeRunEvent({ type: 'release.skipped', payload: {} }, 'Lead')).toBe('No release: releases were turned off when this run started.');
  });
});
