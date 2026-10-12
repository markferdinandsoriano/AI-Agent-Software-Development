import { describe, expect, it } from 'vitest';
import { checkRun, sha } from '../../../test/repository-fixtures';
import { deployment, releaseDetail, releaseRef, releaseReview } from '../../../test/release-fixtures';
import { releasePipeline } from './pipeline';

const words = (steps: ReturnType<typeof releasePipeline>['steps']) => steps.map((step) => `${step.label} — ${step.state}`);

describe('releasePipeline (Phase 6 ux §5.2 item 3)', () => {
  it('reads "Not started" for every step without a record', () => {
    const release = releaseDetail({ status: 'building', phase: 'checks', checkRuns: [], image: { imageId: null, imageRef: null, sizeBytes: null, removedAt: null, hasManifest: false } });
    release.verification = { health: 'not_run', probes: 'not_run', smoke: 'not_run', securityReview: null, qaVerification: null };
    expect(words(releasePipeline(release).steps)).toEqual([
      'Release checks — Running',
      'Image — Not started',
      'Staging deploy and smoke tests — Not started',
      'Security and QA reviews — Not started',
      'Fix round — Not needed',
      'Production decision — Not started',
      'Production — Not started',
    ]);
  });

  it('marks a failed release check and names the next step', () => {
    const release = releaseDetail({
      status: 'build_failed',
      phase: null,
      checkRuns: [checkRun({ step: 'install', trigger: 'release', headSha: sha('c') }), checkRun({ step: 'build', status: 'failed', trigger: 'release', headSha: sha('c') })],
      image: { imageId: null, imageRef: null, sizeBytes: null, removedAt: null, hasManifest: false },
    });
    release.verification = { health: 'not_run', probes: 'not_run', smoke: 'not_run', securityReview: null, qaVerification: null };
    const { steps, failedIndex } = releasePipeline(release);
    expect(steps[0]?.state).toBe('Failed');
    expect(failedIndex).toBe(0);
  });

  it('follows a verified release through the decision to production', () => {
    const id = 'r-1';
    const release = releaseDetail({
      id,
      status: 'released',
      phase: null,
      inProduction: true,
      releasedAt: '2026-10-10T10:00:00.000Z',
      verdict: 'risk',
      fixRound: 1,
      reviews: [releaseReview({ verdict: 'changes_requested' }), releaseReview({ kind: 'qa_verification' })],
      approval: { id: 'a', status: 'approved', askedBecause: 'accepted_risk', decidedBy: { id: 'u', name: 'Olive' }, decidedAt: '2026-10-10T09:30:00.000Z', reason: null, createdAt: '2026-10-10T09:00:00.000Z' },
      deployments: [deployment({ environmentName: 'production', release: releaseRef({ id }), status: 'succeeded' }), deployment({ release: releaseRef({ id }) })],
    });
    release.verification = { health: 'passed', probes: 'passed', smoke: 'passed', securityReview: 'changes_requested', qaVerification: 'passed' };
    expect(words(releasePipeline(release).steps)).toEqual([
      'Release checks — Passed',
      'Image — Built',
      'Staging deploy and smoke tests — Passed',
      'Security and QA reviews — Blocking findings',
      'Fix round — Used 1 of 1',
      'Production decision — Approved by Olive',
      'Production — In production since Oct 10, 2026, 10:00 AM UTC',
    ]);
  });

  it('reads waiting states from the phase and the live freeze', () => {
    const release = releaseDetail({ status: 'verified', phase: 'waiting_for_window', verdict: 'passed' });
    expect(releasePipeline(release, { freezeActive: true }).steps[6]?.state).toBe('Waiting: deploys frozen');
    expect(releasePipeline(release, { freezeActive: false, nextWindow: 'Mon 22:00 UTC' }).steps[6]?.state).toBe('Waiting for a window (Mon 22:00 UTC)');
    expect(releasePipeline(release).steps[5]?.state).toBe('Not needed (policy)');
  });

  it('shows fix rounds off, in progress and skipped smoke tests', () => {
    const off = releaseDetail({ policy: { ...releaseDetail().policy!, maxFixRounds: 0 } });
    expect(releasePipeline(off).steps[4]?.state).toBe('Off (0 rounds)');
    const fixing = releaseDetail({ status: 'verifying', phase: 'fixing', fixRound: 0 });
    expect(releasePipeline(fixing).steps[4]?.state).toBe('Round 1 of 1 in progress');
    const skipped = releaseDetail({ status: 'verified', phase: null, checkRuns: releaseDetail().checkRuns.map((run) => (run.step === 'smoke' ? { ...run, status: 'skipped' as const } : run)) });
    skipped.verification = { ...skipped.verification, smoke: 'skipped' };
    expect(releasePipeline(skipped).steps[2]?.state).toBe('Smoke tests skipped (older project template), checks passed');
  });

  it('reports a production rollback with the release it went back to', () => {
    const id = 'r-2';
    const release = releaseDetail({
      id,
      status: 'verified',
      phase: null,
      deployments: [deployment({ environmentName: 'production', release: releaseRef({ id }), status: 'rolled_back', fromRelease: releaseRef({ tag: 'v0.1.0' }) })],
    });
    const result = releasePipeline(release);
    expect(result.steps[6]?.state).toBe('Failed, rolled back to v0.1.0');
    expect(result.failedIndex).toBe(6);
  });

  it('ignores check runs of another commit', () => {
    const release = releaseDetail({ checkRuns: [checkRun({ step: 'install', status: 'failed', headSha: sha('9'), trigger: 'release' })], status: 'building', phase: 'checks' });
    expect(releasePipeline(release).steps[0]?.state).toBe('Running');
  });
});
