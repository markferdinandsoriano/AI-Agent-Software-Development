import { describe, expect, it } from 'vitest';
import type { ApiError } from '../api/request';
import { cancelDeploymentErrorState, createReleaseErrorState, deploymentErrorState, productionDecisionErrorState, releasePolicyErrorState, schedulingErrorState } from './errors';

const err = (code: string, details?: unknown, status = 409): ApiError => ({ status, code: code as ApiError['code'], message: 'API text', details });
const message = (state: ReturnType<typeof deploymentErrorState>) => (state.status === 'error' ? state.message : '');

describe('deploymentErrorState (Phase 6 ux §16)', () => {
  const ctx = { tag: 'v0.1.0-rc.2', approverRole: 'ADMIN' as const, environment: 'production' as const };

  it('maps every deploy refusal to its copy, keeping the typed values', () => {
    expect(message(deploymentErrorState(err('DEPLOYMENT_IN_PROGRESS', { reason: 'in_progress' }), {}, ctx))).toBe(
      'Another operation on this environment is queued or running. Wait for it to finish; the page has been refreshed.',
    );
    expect(message(deploymentErrorState(err('DEPLOYMENT_IN_PROGRESS', { reason: 'pending_request' }), {}, ctx))).toContain('already waiting');
    expect(message(deploymentErrorState(err('RELEASE_NOT_DEPLOYABLE', { reason: 'not_verified' }), {}, ctx))).toBe(
      'Production takes verified or released releases only. This one isn’t verified.',
    );
    expect(message(deploymentErrorState(err('RELEASE_NOT_DEPLOYABLE', { reason: 'no_previous_release' }), {}, ctx))).toContain('no previous release');
    expect(message(deploymentErrorState(err('RELEASE_IMAGE_MISSING', { reason: 'image_removed' }), {}, ctx))).toBe(
      'The image of v0.1.0-rc.2 was removed from this computer, so it can’t be rolled back to. Deploy a newer release instead.',
    );
    expect(message(deploymentErrorState(err('CONFLICT', { reason: 'already_current' }), {}, ctx))).toBe('v0.1.0-rc.2 is already what production runs.');
    expect(message(deploymentErrorState(err('APPROVER_ROLE_REQUIRED', { reason: 'approver_role' }, 403), {}, ctx))).toBe(
      'Only owners deploy to production in this organization. Your role or the release policy may have changed; reload the page.',
    );
    expect(message(deploymentErrorState(err('API_UNREACHABLE', undefined, 0), { reason: 'why' }, ctx))).toBe('Can’t reach the API. Nothing was changed; your reason is still here.');
    const state = deploymentErrorState(err('API_UNREACHABLE', undefined, 0), { reason: 'why' }, ctx);
    expect(state.status === 'error' && state.values.reason).toBe('why');
  });

  it('links the capacity error to the running environments', () => {
    const state = deploymentErrorState(err('ENVIRONMENT_CAPACITY', { reason: 'capacity', limit: 'organization', max: 3 }), {}, ctx);
    expect(state.status === 'error' && state.message).toBe('No free environment slot: this organization already runs 3 environments, its limit. Stop one, then try again.');
    expect(state.status === 'error' && state.link).toEqual({ href: '/environments', label: 'See running environments' });
    expect(message(deploymentErrorState(err('ENVIRONMENT_CAPACITY', { reason: 'ports_exhausted' }), {}, ctx))).toContain('WORKER_ENV_PORT_RANGE');
  });

  it('puts a missing production reason on the Reason field', () => {
    const state = deploymentErrorState(err('VALIDATION_FAILED', { reason: 'reason_required', fieldErrors: { reason: ['Required'] } }, 400), {}, ctx);
    expect(state.status === 'error' && state.fieldErrors.reason).toEqual(['Required for production deploys.']);
  });
});

describe('productionDecisionErrorState', () => {
  it('maps separation of duties, approver role and validation', () => {
    const ctx = { approverRole: 'ADMIN' as const, accepts: true };
    expect(message(productionDecisionErrorState(err('SEPARATION_OF_DUTIES', { reason: 'accepted_risk_in_scope' }), {}, ctx))).toBe(
      'You accepted a risk included in this release, so another owner or admin must approve it. You can still reject it.',
    );
    expect(message(productionDecisionErrorState(err('SEPARATION_OF_DUTIES', { reason: 'requested_deployment' }), {}, { ...ctx, approverRole: 'OWNER' }))).toBe(
      'You requested this deployment, so another owner must approve it. You can still reject it.',
    );
    expect(message(productionDecisionErrorState(err('APPROVER_ROLE_REQUIRED', {}, 403), {}, ctx))).toContain('Only owners decide production releases');
    expect(message(productionDecisionErrorState(err('APPROVAL_ALREADY_DECIDED'), {}, ctx))).toBe(
      'This production release was already decided, or withdrawn. The page has been refreshed.',
    );
    const validation = productionDecisionErrorState(err('VALIDATION_FAILED', { reason: 'reason_required', fieldErrors: { reason: ['Required'] } }, 400), {}, ctx);
    expect(validation.status === 'error' && validation.fieldErrors.reason).toEqual(['Required: you’re accepting blocking defects.']);
  });
});

describe('createReleaseErrorState', () => {
  it('maps the create refusals, with the owner link for a disabled policy', () => {
    expect(message(createReleaseErrorState(err('RELEASE_TASK_EXISTS'), { owner: false }))).toBe('This project already has a release task. The page has been refreshed.');
    expect(message(createReleaseErrorState(err('CONFLICT', { reason: 'engineering_not_done' }), { owner: false }))).toContain('Every engineering task must succeed');
    expect(message(createReleaseErrorState(err('TOO_MANY_ACTIVE_PROJECTS'), { owner: false }))).toContain('already has 5 open projects');
    const disabled = createReleaseErrorState(err('RELEASE_POLICY_DISABLED'), { owner: true });
    expect(disabled.status === 'error' && disabled.link).toEqual({ href: '/settings/release', label: 'Turn releases on' });
    const viewer = createReleaseErrorState(err('RELEASE_POLICY_DISABLED'), { owner: false });
    expect(viewer.status === 'error' && viewer.link).toBeUndefined();
  });
});

describe('cancel, policy and scheduling errors', () => {
  it('maps them', () => {
    expect(message(cancelDeploymentErrorState(err('CONFLICT', { reason: 'deployment_running' })))).toBe(
      'It already started, so it can’t be cancelled. The page has been refreshed.',
    );
    const approvers = releasePolicyErrorState(err('NOT_ENOUGH_APPROVERS'), {}, { approverRole: 'OWNER' });
    expect(approvers.status === 'error' && approvers.fieldErrors.separationOfDuties).toEqual([
      'Separation of duties needs at least two members who can approve (owners). Invite or promote one first.',
    ]);
    expect(approvers.status === 'error' && approvers.link).toEqual({ href: '/settings/members', label: 'Members' });
    expect(message(releasePolicyErrorState(err('FORBIDDEN', undefined, 403), {}, { approverRole: 'ADMIN' }))).toBe(
      'Only the owner can change the release policy. Your role may have changed; reload the page.',
    );
    expect(message(schedulingErrorState(err('FORBIDDEN', undefined, 403), {}))).toBe('Only the owner can change scheduling. Your role may have changed; reload the page.');
  });
});
