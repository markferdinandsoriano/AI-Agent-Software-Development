import type { ApiError } from '../api/request';
import { type ActionState, apiErrorState, formErrorState } from '../actions/state';
import { approverPlural } from './format';

/**
 * The Phase 6 error copy (ux spec §16): every 403 and 409 of a release, deployment or production decision names the
 * cause and the next step. Inputs are kept (`values`); the API's own message is used only when no copy applies.
 */

type Role = 'ADMIN' | 'OWNER';

const reasonOf = (error: ApiError): string | null => {
  const details = error.details;
  return typeof details === 'object' && details !== null && 'reason' in details && typeof details.reason === 'string' ? details.reason : null;
};
const numberDetail = (error: ApiError, key: string): number | null => {
  const details = error.details;
  if (typeof details !== 'object' || details === null || !(key in details)) return null;
  const value = (details as Record<string, unknown>)[key];
  return typeof value === 'number' ? value : null;
};

const withField = (message: string, values: Record<string, string>, field: string, fieldMessage: string): ActionState => ({
  status: 'error',
  message,
  fieldErrors: { [field]: [fieldMessage] },
  values,
});

export interface DeploymentErrorContext {
  /** The release being deployed, rolled back to or started. */
  tag?: string | null;
  approverRole: Role;
  environment: 'staging' | 'production';
}

/** A deploy, roll back, stop or start request (§16). */
export function deploymentErrorState(error: ApiError, values: Record<string, string>, ctx: DeploymentErrorContext): ActionState {
  const reason = reasonOf(error);
  const tag = ctx.tag ?? 'This release';
  switch (error.code) {
    case 'DEPLOYMENT_IN_PROGRESS':
      return formErrorState(
        reason === 'pending_request'
          ? 'A deploy request for this environment is already waiting (for approval or a window). Cancel it first, or wait for it. The page has been refreshed.'
          : 'Another operation on this environment is queued or running. Wait for it to finish; the page has been refreshed.',
        values,
      );
    case 'RELEASE_NOT_DEPLOYABLE':
      switch (reason) {
        case 'not_verified':
          return formErrorState('Production takes verified or released releases only. This one isn’t verified.', values);
        case 'no_image':
          return formErrorState('This release has no image to deploy (it didn’t finish building, or its image was removed).', values);
        case 'other_project':
          return formErrorState('This release belongs to another project.', values);
        case 'no_previous_release':
          return formErrorState('There’s no previous release to roll back to. The page has been refreshed.', values);
        case 'no_current_release':
          return formErrorState('This environment has no release to start. Deploy a release instead. The page has been refreshed.', values);
        default:
          return apiErrorState(error, values);
      }
    case 'RELEASE_IMAGE_MISSING':
      return formErrorState(`The image of ${tag} was removed from this computer, so it can’t be rolled back to. Deploy a newer release instead.`, values);
    case 'ENVIRONMENT_CAPACITY': {
      if (reason === 'ports_exhausted') {
        return formErrorState('Every port reserved for environments is in use. The worker’s port range (WORKER_ENV_PORT_RANGE) has to be widened by whoever runs it.', values);
      }
      const max = numberDetail(error, 'max');
      return {
        status: 'error',
        message: `No free environment slot: ${max ?? 'All'} environments are already running on this computer. Stop one, then try again.`,
        fieldErrors: {},
        values,
        link: { href: '/environments', label: 'See running environments' },
      };
    }
    case 'CONFLICT':
      switch (reason) {
        case 'already_running':
          return formErrorState('It’s already running. The page has been refreshed.', values);
        case 'already_stopped':
          return formErrorState('It’s already stopped. The page has been refreshed.', values);
        case 'already_current':
          return formErrorState(`${tag} is already what production runs.`, values);
        default:
          return apiErrorState(error, values);
      }
    case 'APPROVER_ROLE_REQUIRED':
      return formErrorState('Only owners deploy to production in this organization. Your role or the release policy may have changed; reload the page.', values);
    case 'VALIDATION_FAILED':
      if (reason === 'reason_required') return withField('Check the highlighted fields and try again.', values, 'reason', 'Required for production deploys.');
      return apiErrorState(error, values);
    case 'FORBIDDEN':
      return formErrorState('Only owners and admins can do this. Your role may have changed; reload the page.', values);
    case 'NOT_FOUND':
      return formErrorState('This environment no longer exists, or it belongs to another organization.', values);
    case 'API_UNREACHABLE':
      return formErrorState(values.reason ? 'Can’t reach the API. Nothing was changed; your reason is still here.' : 'Can’t reach the API. Nothing was changed; try again.', values);
    default:
      return apiErrorState(error, values);
  }
}

/** Cancel request (§9.5.6). */
export function cancelDeploymentErrorState(error: ApiError): ActionState {
  const reason = reasonOf(error);
  if (error.code === 'CONFLICT' && reason === 'deployment_running') return formErrorState('It already started, so it can’t be cancelled. The page has been refreshed.', {});
  if (error.code === 'CONFLICT' && reason === 'deployment_finished') return formErrorState('It already finished, so there is nothing to cancel. The page has been refreshed.', {});
  if (error.code === 'NOT_FOUND') return formErrorState('This deployment no longer exists, or it belongs to another organization.', {});
  if (error.code === 'FORBIDDEN') return formErrorState('Only owners and admins can do this. Your role may have changed; reload the page.', {});
  if (error.code === 'API_UNREACHABLE') return formErrorState('Can’t reach the API. Nothing was changed; try again.', {});
  return apiErrorState(error, {});
}

/** Approve or reject a production release (§10.4, §16). */
export function productionDecisionErrorState(error: ApiError, values: Record<string, string>, ctx: { approverRole: Role; accepts: boolean }): ActionState {
  const reason = reasonOf(error);
  const another = approverPlural(ctx.approverRole);
  switch (error.code) {
    case 'SEPARATION_OF_DUTIES':
      return formErrorState(
        reason === 'requested_deployment'
          ? `You requested this deployment, so another ${another} must approve it. You can still reject it.`
          : `You accepted a risk included in this release, so another ${another} must approve it. You can still reject it.`,
        values,
      );
    case 'APPROVER_ROLE_REQUIRED':
      return formErrorState('Only owners decide production releases in this organization. Your role or the release policy may have changed; reload the page.', values);
    case 'APPROVAL_ALREADY_DECIDED':
      return formErrorState('This production release was already decided, or withdrawn. The page has been refreshed.', values);
    case 'VALIDATION_FAILED':
      if (reason === 'reason_required' || ctx.accepts) return withField('Check the highlighted fields and try again.', values, 'reason', 'Required: you’re accepting blocking defects.');
      return apiErrorState(error, values);
    case 'FORBIDDEN':
      return formErrorState('Only owners and admins can do this. Your role may have changed; reload the page.', values);
    case 'NOT_FOUND':
      return formErrorState('This approval no longer exists, or it belongs to another organization.', values);
    case 'API_UNREACHABLE':
      return formErrorState('Can’t reach the API. Nothing was changed; your reason is still here.', values);
    default:
      return apiErrorState(error, values);
  }
}

/** Create release (§11.3, §16). */
export function createReleaseErrorState(error: ApiError, ctx: { owner: boolean }): ActionState {
  const reason = reasonOf(error);
  switch (error.code) {
    case 'RELEASE_TASK_EXISTS':
      return formErrorState('This project already has a release task. The page has been refreshed.', {});
    case 'RELEASE_POLICY_DISABLED':
      return ctx.owner
        ? { status: 'error', message: 'Releases are turned off in the release policy.', fieldErrors: {}, values: {}, link: { href: '/settings/release', label: 'Turn releases on' } }
        : formErrorState('Releases are turned off in the release policy. Only the owner can turn them on.', {});
    case 'CONFLICT':
      if (reason === 'no_repository') return formErrorState('A release needs the project’s repository, and this project has none.', {});
      if (reason === 'engineering_not_done') {
        return formErrorState('Every engineering task must succeed before a release. Retry the failed tasks first; the project then completes and can be released.', {});
      }
      return apiErrorState(error, {});
    case 'TOO_MANY_ACTIVE_PROJECTS':
      return formErrorState('Creating a release reopens this project, and the organization already has 5 open projects. Finish or cancel one first.', {});
    case 'PROJECT_CANCELLED':
      return formErrorState('A cancelled project can’t be released.', {});
    case 'FORBIDDEN':
      return formErrorState('Only owners and admins can do this. Your role may have changed; reload the page.', {});
    case 'NOT_FOUND':
      return formErrorState('This project no longer exists, or it belongs to another organization.', {});
    case 'API_UNREACHABLE':
      return formErrorState('Can’t reach the API. Nothing was changed; try again.', {});
    default:
      return apiErrorState(error, {});
  }
}

/** Release settings forms (§14.3–14.5). */
export function releasePolicyErrorState(error: ApiError, values: Record<string, string>, ctx: { approverRole: Role }): ActionState {
  switch (error.code) {
    case 'NOT_ENOUGH_APPROVERS':
      return {
        status: 'error',
        message: 'Check the highlighted fields and try again.',
        fieldErrors: {
          separationOfDuties: [`Separation of duties needs at least two members who can approve (${ctx.approverRole === 'OWNER' ? 'owners' : 'owners and admins'}). Invite or promote one first.`],
        },
        values,
        link: { href: '/settings/members', label: 'Members' },
      };
    case 'FORBIDDEN':
      return formErrorState('Only the owner can change the release policy. Your role may have changed; reload the page.', values);
    case 'API_UNREACHABLE':
      return formErrorState('Can’t reach the API. Your changes are still here; try again.', values);
    default:
      return apiErrorState(error, values);
  }
}

export function schedulingErrorState(error: ApiError, values: Record<string, string>): ActionState {
  if (error.code === 'FORBIDDEN') return formErrorState('Only the owner can change scheduling. Your role may have changed; reload the page.', values);
  if (error.code === 'API_UNREACHABLE') return formErrorState('Can’t reach the API. Your changes are still here; try again.', values);
  if (error.code === 'VALIDATION_FAILED') return formErrorState('Choose one of the listed options.', values);
  return apiErrorState(error, values);
}
