import { describe, expect, it } from 'vitest';
import type { BoardTask } from '@aico/shared';
import { releaseCardLine } from './release-line';

const task = (overrides: Partial<BoardTask> = {}): BoardTask =>
  ({ kind: 'release', approvalKind: null, release: { releaseId: 'r', version: '0.1.0', candidate: 2, status: 'verifying', phase: 'smoke' }, ...overrides }) as BoardTask;

describe('releaseCardLine (Phase 6 ux §12)', () => {
  it('words the release task per column', () => {
    expect(releaseCardLine(task(), 'running', { freezeActive: false })).toBe('Release v0.1.0-rc.2: Smoke tests');
    expect(releaseCardLine(task({ release: null }), 'running', { freezeActive: false })).toBe('Release: starting');
    expect(releaseCardLine(task({ release: { releaseId: 'r', version: '0.1.0', candidate: 2, status: 'verified', phase: 'waiting_for_window' } }), 'queued', { freezeActive: true })).toBe(
      'Release v0.1.0-rc.2: Waiting: deploys frozen',
    );
    expect(releaseCardLine(task({ approvalKind: 'production_release' }), 'awaiting', { freezeActive: false })).toBe('Production release waiting for a decision');
    expect(releaseCardLine(task({ release: { releaseId: 'r', version: '0.1.0', candidate: 2, status: 'released', phase: null } }), 'done', { freezeActive: false })).toBe('Released v0.1.0');
    expect(releaseCardLine(task({ release: null }), 'done', { freezeActive: false })).toBe('Finished without a new release');
    expect(releaseCardLine(task({ release: { releaseId: 'r', version: '0.1.0', candidate: 2, status: 'build_failed', phase: null } }), 'failed', { freezeActive: false })).toBe(
      'Release main didn’t build or pass its checks',
    );
    expect(releaseCardLine(task({ kind: 'work' }), 'running', { freezeActive: false })).toBeNull();
  });
});
