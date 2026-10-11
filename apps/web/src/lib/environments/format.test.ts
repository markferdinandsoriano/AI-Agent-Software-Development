import { describe, expect, it } from 'vitest';
import {
  actionPhases,
  capacityErrorMessage,
  capacityView,
  deploymentActionWord,
  deploymentByWord,
  deploymentFailureSentence,
  deploymentPhaseWord,
  deploymentStatusBadge,
  environmentHealthBadge,
  environmentSentence,
  environmentStatusBadge,
  environmentWord,
  isReleaseStop,
  pendingLine,
} from './format';

describe('environment vocabulary (Phase 6 ux §1.4)', () => {
  it('keeps status and health as two separate words', () => {
    expect(environmentStatusBadge('running')).toEqual({ label: 'Running', variant: 'neutral' });
    expect(environmentStatusBadge('empty')).toEqual({ label: 'Nothing deployed', variant: 'outline' });
    expect(environmentStatusBadge('failed')).toEqual({ label: 'Failed', variant: 'destructive' });
    expect(environmentHealthBadge('unknown')).toEqual({ label: 'Not checked yet', variant: 'outline' });
    expect(environmentHealthBadge('unhealthy')).toEqual({ label: 'Unhealthy', variant: 'destructive' });
    expect(environmentWord('staging')).toBe('Staging');
  });

  it('recognises the automatic staging stop after a release (REQ-130)', () => {
    const stop = { action: 'stop', trigger: 'release_pipeline' };
    expect(isReleaseStop('staging', stop)).toBe(true);
    expect(isReleaseStop('production', stop)).toBe(false);
    expect(isReleaseStop('staging', { action: 'stop', trigger: 'manual' })).toBe(false);
    expect(isReleaseStop('staging', null)).toBe(false);
  });

  it('builds the first matching status sentence; stopped, failed and unhealthy never read alike', () => {
    const base = { name: 'staging', status: 'running', health: 'healthy', currentTag: 'v0.1.0-rc.1', lastDeployment: null } as const;
    expect(environmentSentence(base)).toBe('Serving v0.1.0-rc.1 and answering health checks.');
    expect(environmentSentence({ ...base, health: 'unknown' })).toBe('Serving v0.1.0-rc.1. The first health check runs within a minute.');
    expect(environmentSentence({ ...base, health: 'unhealthy' })).toBe(
      'Serving v0.1.0-rc.1, but the last 3 health checks failed. Nothing is redeployed automatically: roll back, or stop and start it.',
    );
    expect(environmentSentence({ ...base, status: 'stopped', lastDeployment: { action: 'stop', trigger: 'release_pipeline', finishedAt: '2026-10-11T08:00:00.000Z' }, productionTag: 'v0.1.0' })).toBe(
      'Stopped automatically when v0.1.0 went to production, so it doesn’t hold an environment slot. It starts again for the next release candidate. Its release is kept, so it can be started now.',
    );
    expect(environmentSentence({ ...base, status: 'stopped', lastDeployment: { action: 'stop', trigger: 'manual', finishedAt: '2026-10-11T08:00:00.000Z' }, stoppedBy: 'Olive' })).toBe(
      'Stopped by Olive Oct 11, 2026, 8:00 AM UTC. Its address doesn’t answer until it’s started. Its release (v0.1.0-rc.1) is kept.',
    );
    expect(environmentSentence({ ...base, name: 'production', status: 'failed', currentTag: null })).toContain('nothing is served');
    expect(environmentSentence({ ...base, status: 'empty', currentTag: null })).toBe('Nothing has been deployed here yet. The release pipeline deploys each candidate here.');
    expect(environmentSentence({ ...base, name: 'production', status: 'empty', currentTag: null, autoPromote: false })).toBe(
      'Nothing has been deployed here yet. Verified releases are promoted here after approval under the release policy.',
    );
    expect(environmentSentence({ ...base, status: 'deploying', activeAction: 'rollback', activePhase: 'health' })).toBe(
      'Rolling back: Health check. v0.1.0-rc.1 keeps serving until the switch.',
    );
    expect(environmentSentence({ ...base, status: 'deploying', activeAction: 'stop' })).toBe('Stopping.');
  });
});

describe('deployment vocabulary (§1.7)', () => {
  it('words actions, triggers, statuses and phases', () => {
    expect(deploymentActionWord('rollback')).toBe('Roll back');
    expect(deploymentByWord({ trigger: 'manual', requestedBy: { name: 'Olive' } })).toEqual({ text: 'Olive' });
    expect(deploymentByWord({ trigger: 'reconcile', requestedBy: null })).toEqual({ text: 'Worker restart', sr: ' (automatic repair after the worker restarted)' });
    expect(deploymentByWord({ trigger: 'release_pipeline', requestedBy: null })).toEqual({ text: 'Release pipeline' });
    expect(deploymentStatusBadge('waiting', { notBefore: null })).toEqual({ label: 'Waiting: frozen', variant: 'warning' });
    expect(deploymentStatusBadge('waiting', { notBefore: '2026-10-12T22:00:00.000Z' })).toEqual({ label: 'Waiting for a window', variant: 'warning' });
    expect(deploymentStatusBadge('rolled_back')).toEqual({ label: 'Rolled back automatically', variant: 'destructive' });
    expect(deploymentPhaseWord('probes')).toBe('Platform checks');
  });

  it('lists the phases each action goes through', () => {
    expect(actionPhases('deploy', 'staging')).toEqual(['starting', 'health', 'probes', 'smoke', 'switching', 'draining']);
    expect(actionPhases('deploy', 'production')).toEqual(['starting', 'health', 'probes', 'switching', 'draining']);
    expect(actionPhases('rollback', 'staging')).toEqual(['starting', 'health', 'probes', 'switching', 'draining']);
    expect(actionPhases('stop', 'production')).toEqual([]);
  });

  it('explains failures, naming what kept serving', () => {
    expect(deploymentFailureSentence({ failureDetail: 'interrupted' })).toContain('The worker stopped during this operation');
    expect(deploymentFailureSentence({ failureDetail: 'release_image_missing', tag: 'v0.1.0-rc.1' })).toContain('The image of v0.1.0-rc.1 was no longer on this computer');
    expect(deploymentFailureSentence({ failureDetail: 'health_failed', currentTag: 'v0.1.0' })).toBe(
      'The new version failed the health check, so traffic never switched. v0.1.0 kept serving.',
    );
    expect(deploymentFailureSentence({ failureDetail: 'smoke_failed', currentTag: null })).toBe('The new version failed the smoke tests, so traffic never switched. Nothing kept serving.');
    expect(deploymentFailureSentence({ failureDetail: null })).toBeNull();
  });

  it('says what a pending request waits for', () => {
    expect(pendingLine({ action: 'deploy', status: 'awaiting_approval', tag: 'v0.1.0' })).toBe('Waiting: Deploy v0.1.0 — waiting for approval');
    expect(pendingLine({ action: 'deploy', status: 'waiting', tag: 'v0.1.0', notBefore: null })).toBe('Waiting: Deploy v0.1.0 — frozen');
    expect(pendingLine({ action: 'start', status: 'queued', tag: 'v0.1.0' })).toBe('Waiting: Start v0.1.0 — queued');
  });
});

describe('capacityView (§6.1, V-27): every capacity sentence comes from here', () => {
  it('counts this organization’s environments against its quota; no host-wide count exists', () => {
    expect(capacityView({ available: true, organizationRunning: 1, organizationMax: 4 })).toEqual({
      full: false,
      slotFree: true,
      line: '1 of 4 environment slots for this organization are in use.',
      title: 'No free environment slot (1 of 4 for this organization in use)',
      reason: 'This organization already runs as many environments as it may.',
      inUse: '(1 of 4 for this organization in use)',
      waiting: '1 of 4 environment slots for this organization are in use',
    });
  });

  it('tells the organization’s quota apart from a full computer', () => {
    const quota = capacityView({ available: false, organizationRunning: 4, organizationMax: 4 });
    expect(quota).toMatchObject({ full: true, slotFree: false, title: 'No free environment slot (4 of 4 for this organization in use)' });
    expect(quota.reason).toBe('This organization already runs as many environments as it may.');
    const host = capacityView({ available: false, organizationRunning: 1, organizationMax: 4 });
    expect(host).toMatchObject({ full: true, title: 'No free environment slot on this computer' });
    expect(host.reason).toBe('Every environment slot on this computer is taken.');
    expect(host.waiting).toBe('every environment slot on this computer is taken');
    expect(capacityView({ available: true, organizationRunning: 1, organizationMax: 1 }).line).toBe('1 of 1 environment slot for this organization is in use.');
  });
});

describe('capacityErrorMessage (§16, V-27)', () => {
  it('names the limit that was hit: the organization’s quota, this computer’s, or the port range', () => {
    expect(capacityErrorMessage({ reason: 'capacity', limit: 'organization', max: 3 })).toBe(
      'No free environment slot: this organization already runs 3 environments, its limit. Stop one, then try again.',
    );
    expect(capacityErrorMessage({ reason: 'capacity', limit: 'host', max: 6 })).toBe(
      'No free environment slot on this computer: all 6 are taken. Try again when one frees up, or stop one of this organization’s environments.',
    );
    expect(capacityErrorMessage({ reason: 'capacity' })).toBe(
      'No free environment slot on this computer. Try again when one frees up, or stop one of this organization’s environments.',
    );
    expect(capacityErrorMessage({ reason: 'ports_exhausted' })).toContain('WORKER_ENV_PORT_RANGE');
    expect(capacityErrorMessage(undefined)).toContain('No free environment slot');
  });
});
