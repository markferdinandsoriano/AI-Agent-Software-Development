import { describe, expect, it } from 'vitest';
import { run, task } from '../../../test/project-fixtures';
import { fixRounds, isReleaseFixTask, releaseStatusLine } from './release-block';

const release = { releaseId: 'r1', version: '0.1.0', candidate: 1, tag: 'v0.1.0-rc.1', status: 'verifying' as const, phase: 'smoke' as const, verdict: null, fixRound: 0, environments: [] };

describe('release block (Phase 6 ux §11.2)', () => {
  it('counts merged engineering tasks while pending', () => {
    const rel = task({ kind: 'release', status: 'pending', assigneeRole: 'ENGINEERING_LEAD' });
    const engineering = [task({ status: 'succeeded' }), task({ status: 'running' })];
    expect(releaseStatusLine({ task: rel, engineering, fixes: [], runs: [], phase: {}, manage: true })?.text).toBe('Waits for every engineering task to merge (1 of 2 merged).');
  });

  it('names the open fix round', () => {
    const rel = task({ kind: 'release', status: 'pending', release: { ...release, fixRound: 1, phase: 'fixing' } });
    const fixes = [task({ delegationKey: 'release-fix-1-backend', status: 'running' })];
    expect(releaseStatusLine({ task: rel, engineering: [], fixes, runs: [], phase: {}, manage: true })?.text).toBe(
      'Waiting for fix round 1: 1 fix task must merge before candidate 2 is cut.',
    );
  });

  it('words running, waiting, released and the production decision', () => {
    expect(releaseStatusLine({ task: task({ kind: 'release', status: 'running', release }), engineering: [], fixes: [], runs: [], phase: {}, manage: true })?.text).toBe(
      'Running — Smoke tests on v0.1.0-rc.1. The new version is up on staging; the template’s smoke tests are running against it.',
    );
    expect(
      releaseStatusLine({
        task: task({ kind: 'release', status: 'queued', release: { ...release, status: 'verified', phase: 'waiting_for_window' } }),
        engineering: [],
        fixes: [],
        runs: [],
        phase: { freezeActive: true, freezeReason: 'Launch' },
        manage: true,
      })?.text,
    ).toBe('Ready for production, but production deploys are frozen: “Launch”. It deploys when the freeze is lifted.');
    expect(
      releaseStatusLine({ task: task({ kind: 'release', status: 'succeeded', release: { ...release, status: 'released', phase: null } }), engineering: [], fixes: [], runs: [], phase: {}, manage: true })?.text,
    ).toBe('Released: v0.1.0 is in production.');
    const awaiting = releaseStatusLine({
      task: task({ kind: 'release', status: 'awaiting_approval', approvalKind: 'production_release', release: { ...release, status: 'verified', phase: 'awaiting_approval' } }),
      engineering: [],
      fixes: [],
      runs: [],
      phase: { askedBecause: 'always', askedCount: 0 },
      manage: true,
    });
    expect(awaiting).toEqual({
      text: 'v0.1.0-rc.1 is verified and waits for a production decision: the release policy asks for approval of every production release.',
      decisionHref: '/releases/r1#decision-heading',
    });
  });

  it('explains a failed release from its latest run', () => {
    const rel = task({ kind: 'release', status: 'failed', release: { ...release, status: 'build_failed', phase: null } });
    const runs = [run(rel.id, { status: 'failed', failureDetail: 'release_build_failed' })];
    expect(releaseStatusLine({ task: rel, engineering: [], fixes: [], runs, phase: {}, manage: false })?.text).toContain('Nothing was deployed.');
  });

  it('groups fix tasks by round, newest first', () => {
    const groups = fixRounds([task({ delegationKey: 'release-fix-1-web' }), task({ delegationKey: 'release-fix-2-api' }), task({ delegationKey: 'release-fix-1-api' })]);
    expect(groups.map((g) => [g.round, g.tasks.length])).toEqual([
      [2, 1],
      [1, 2],
    ]);
    expect(isReleaseFixTask({ delegationKey: 'release-fix-1-web' })).toBe(true);
    expect(isReleaseFixTask({ delegationKey: 'web' })).toBe(false);
  });
});
