import { describe, expect, it } from 'vitest';
import {
  askedBecauseSentence,
  candidateWords,
  fixRoundOfKey,
  formatImageId,
  formatImageSize,
  phaseSentence,
  phaseShort,
  releaseFailureShort,
  releaseFailureText,
  releaseStatusBadge,
  releaseVerdictBadge,
  releaseReviewVerdictLine,
  verdictClause,
  versionRule,
} from './format';

describe('release vocabulary (Phase 6 ux §1.1–1.3)', () => {
  it('words every release status, and a newer value as itself', () => {
    expect(releaseStatusBadge('building')).toEqual({ label: 'Building', variant: 'outline' });
    expect(releaseStatusBadge('build_failed')).toEqual({ label: 'Build failed', variant: 'destructive' });
    expect(releaseStatusBadge('released')).toEqual({ label: 'Released', variant: 'success' });
    expect(releaseStatusBadge('superseded')).toEqual({ label: 'Superseded', variant: 'neutral' });
    expect(releaseStatusBadge('mystery')).toEqual({ label: 'mystery', variant: 'neutral' });
  });

  it('tells the two waiting_for_window phases apart by the live freeze', () => {
    expect(phaseShort('waiting_for_window', { freezeActive: true })).toBe('Waiting: deploys frozen');
    expect(phaseShort('waiting_for_window', { freezeActive: false })).toBe('Waiting for a deploy window');
    expect(phaseShort('fixing', { fixRound: 2 })).toBe('Fix round 2');
    expect(phaseShort('smoke')).toBe('Smoke tests');
  });

  it('builds phase sentences from recorded facts only', () => {
    expect(phaseSentence('checks', { sha7: 'abc1234' })).toBe('Install, build, lint, test and the dependency audit are running on commit abc1234.');
    expect(phaseSentence('waiting_for_window', { freezeActive: true, freezeReason: 'Launch week' })).toBe(
      'Ready for production, but production deploys are frozen: “Launch week”. It deploys when the freeze is lifted.',
    );
    expect(phaseSentence('waiting_for_window', { nextWindow: 'Mon 22:00 UTC' })).toBe('Ready for production. It deploys at the next deploy window: Mon 22:00 UTC.');
    expect(phaseSentence('waiting_for_capacity', { capacity: '6 of 6 environments on this computer are running' })).toBe(
      'Waiting for a free environment slot: 6 of 6 environments on this computer are running. It checks again every 5 minutes.',
    );
    expect(phaseSentence('reviewing', { securityReview: true, qaVerification: false })).toBe('Staging now serves this candidate. The Security agent is reviewing it.');
    expect(phaseSentence('deploying_production', { previousTag: null })).toBe(
      'Deploying to production. If the check after the switch fails, production goes back to serving nothing automatically.',
    );
  });

  it('words verdicts and the risk clause', () => {
    expect(releaseVerdictBadge('risk')).toEqual({ label: 'Open findings', variant: 'warning' });
    expect(verdictClause('passed', 0)).toBe('No blocking problem was found.');
    expect(verdictClause('risk', 1)).toBe('1 blocking finding is still open after the fix rounds, so production needs an owner or admin to accept it with a reason.');
    expect(verdictClause('risk', 3)).toContain('3 blocking findings are still open');
  });

  it('says why production asks', () => {
    expect(askedBecauseSentence('always', 0)).toBe('the release policy asks for approval of every production release');
    expect(askedBecauseSentence('accepted_risk', 1)).toBe('1 defect was accepted or marked won’t fix in this release’s scope');
    // S6-11 (V-29): a high or critical release defect a reviewer reported fixed is risk until a person looks.
    expect(askedBecauseSentence('accepted_risk', 0, 0, 1)).toBe('1 high-severity release defect was reported fixed only by a release reviewer, not confirmed by a check');
    expect(askedBecauseSentence('accepted_risk', 2, 0, 1)).toBe(
      '2 defects were accepted or marked won’t fix in this release’s scope, and 1 high-severity release defect was reported fixed only by a release reviewer, not confirmed by a check',
    );
    expect(askedBecauseSentence('accepted_risk', 0)).toBe('defects in this release’s scope were accepted, marked won’t fix, or reported fixed only by a release reviewer');
    expect(askedBecauseSentence('open_release_defects', 2)).toBe('2 blocking defects are still open');
    expect(askedBecauseSentence('always', 2)).toBe('the release policy asks for every production release, and 2 blocking defects are still open');
  });

  it('formats image ids, sizes, candidates and fix rounds', () => {
    expect(formatImageId(`sha256:${'a'.repeat(64)}`)).toBe(`sha256:${'a'.repeat(12)}`);
    expect(formatImageSize(5 * 1024 * 1024 + 300 * 1024)).toBe('5.3 MB');
    expect(formatImageSize(42 * 1024 * 1024)).toBe('42 MB');
    expect(candidateWords('0.1.0', 2)).toBe('v0.1.0, candidate 2');
    expect(fixRoundOfKey('release-fix-2-backend')).toBe(2);
    expect(fixRoundOfKey('api')).toBeNull();
    expect(fixRoundOfKey(null)).toBeNull();
  });

  it('names the version rule', () => {
    expect(versionRule('0.1.0')).toBe('First release.');
    expect(versionRule('0.2.0')).toBe('Minor release: includes new work.');
    expect(versionRule('0.2.1')).toBe('Patch release: every change is a release fix.');
  });

  it('words release review verdicts', () => {
    expect(releaseReviewVerdictLine({ verdict: 'passed', skipReason: null, blocking: 0, block: 'high' })).toBe('No finding at or above high severity.');
    expect(releaseReviewVerdictLine({ verdict: 'changes_requested', skipReason: null, blocking: 2, block: 'high' })).toBe('2 blocking findings.');
    expect(releaseReviewVerdictLine({ verdict: 'skipped', skipReason: 'policy_off', blocking: 0, block: 'high' })).toBe('Turned off in the release policy when this candidate was cut.');
  });

  it('explains release run failures, hiding reasons and next steps from viewers', () => {
    expect(releaseFailureText({ failureDetail: 'release_build_failed', sha7: 'abc1234', step: 'build', manage: true, targetBranch: 'main' })).toBe(
      'The release checks or the image build failed on main at commit abc1234 (Build). The merged changes don’t build or pass together, and no agent repairs main by itself. Nothing was deployed. Fix main, then retry the release task.',
    );
    expect(releaseFailureText({ failureDetail: 'release_build_failed', sha7: 'abc1234', step: null, manage: false, targetBranch: 'aico/shop' })).toBe(
      'The release checks or the image build failed on aico/shop at commit abc1234. The merged changes don’t build or pass together, and no agent repairs aico/shop by itself. Nothing was deployed.',
    );
    expect(releaseFailureText({ failureDetail: 'release_rejected', decidedBy: 'Olive', reason: 'Not now', manage: true, targetBranch: 'main' })).toBe(
      'Olive rejected the production release: “Not now”. The candidate stays on staging. Retrying cuts a new candidate from the latest main.',
    );
    expect(releaseFailureText({ failureDetail: 'release_rejected', decidedBy: 'Olive', reason: null, manage: false })).toBe(
      'Olive rejected the production release. The candidate stays on staging. Retrying cuts a new candidate from the latest commit of the target branch.',
    );
    expect(releaseFailureText({ failureDetail: 'production_deploy_failed', previousTag: 'v0.1.0' })).toContain('went back to v0.1.0 automatically');
    expect(releaseFailureText({ failureDetail: 'unknown_thing' })).toBeNull();
    expect(releaseFailureShort('verification_failed')).toBe('smoke tests kept failing on staging');
    expect(releaseFailureShort('release_build_failed', 'aico/shop')).toBe('aico/shop didn’t build or pass its checks');
  });
});

describe('releaseStatusSentence (§1.1)', () => {
  const base = { sha7: 'abc1234', fixRound: 1, maxFixRounds: 1, finalTag: null, inProduction: false, releasedAt: null, productionTag: null, decidedBy: null, decidedAt: null, formatDate: (iso: string) => iso.slice(0, 10) };
  it('words each status from recorded facts', async () => {
    const { releaseStatusSentence } = await import('./format');
    expect(releaseStatusSentence({ ...base, status: 'building' })).toBe('Being built: release checks and the image run on commit abc1234.');
    expect(releaseStatusSentence({ ...base, status: 'verification_failed' })).toBe(
      'Smoke tests still failed after 1 of 1 fix round, so this candidate can’t go to production. Staging still serves the release it had before.',
    );
    expect(releaseStatusSentence({ ...base, status: 'released', inProduction: true, finalTag: 'v0.1.0', releasedAt: '2026-10-11T00:00:00.000Z' })).toBe(
      'Released: in production as v0.1.0 since 2026-10-11.',
    );
    expect(releaseStatusSentence({ ...base, status: 'released', releasedAt: '2026-10-11T00:00:00.000Z', productionTag: 'v0.2.0' })).toBe('Released 2026-10-11; production now runs v0.2.0.');
    expect(releaseStatusSentence({ ...base, status: 'rejected', decidedBy: 'Olive', decidedAt: '2026-10-11T00:00:00.000Z' })).toBe(
      'Olive rejected this release for production 2026-10-11. It stays on staging for inspection.',
    );
  });
});
