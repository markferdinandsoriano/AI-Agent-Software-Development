import { hasAtLeastRole, type EnvironmentSummary, type MemberRole } from '@aico/shared';
import { isOperationInProgress } from './format';

/**
 * Which environment actions a member sees (Phase 6 ux §9.4). Role-based absence hides a control (with one sentence);
 * state-based absence replaces it with a text line naming the action and why (V-1). One operation at a time: while one
 * is queued or running every action is replaced (V-13); a pending request blocks only another deploy (A-10).
 */

export type ActionAvailability = { kind: 'hidden' } | { kind: 'shown'; tag?: string } | { kind: 'text'; text: string };

export interface EnvironmentActions {
  deploy: ActionAvailability;
  rollback: ActionAvailability;
  stop: ActionAvailability;
  start: ActionAvailability;
  inProgress: boolean;
  /** One sentence for role-based absence, or null. */
  roleNote: string | null;
}

type Environment = Pick<EnvironmentSummary, 'name' | 'status' | 'desiredState' | 'currentRelease' | 'previousRelease' | 'activeDeployment'>;

const HIDDEN: ActionAvailability = { kind: 'hidden' };
const SHOWN: ActionAvailability = { kind: 'shown' };
const text = (value: string): ActionAvailability => ({ kind: 'text', text: value });

export function environmentActions(env: Environment, ctx: { role: MemberRole | undefined; approverRole: 'ADMIN' | 'OWNER'; slotFree: boolean }): EnvironmentActions {
  const manage = ctx.role !== undefined && hasAtLeastRole(ctx.role, 'ADMIN');
  const inProgress = isOperationInProgress(env.activeDeployment?.status);
  if (!manage) {
    return { deploy: HIDDEN, rollback: HIDDEN, stop: HIDDEN, start: HIDDEN, inProgress, roleNote: 'Owners and admins can deploy, roll back, stop and start environments.' };
  }
  const production = env.name === 'production';
  const mayDeploy = !production || (ctx.role !== undefined && hasAtLeastRole(ctx.role, ctx.approverRole));
  const pendingRequest = env.activeDeployment !== null && !inProgress;
  const running = env.status === 'running';
  const busy = 'An operation is in progress.';

  let deploy: ActionAvailability = HIDDEN;
  if (mayDeploy) {
    if (inProgress) deploy = text(`Deploy: not available. ${busy}`);
    else if (pendingRequest) deploy = text('Deploy: not available. A deploy request is already waiting.');
    else if (!ctx.slotFree && env.desiredState !== 'running') deploy = text('Deploy: not available. No free environment slot.');
    else deploy = SHOWN;
  }

  let rollback: ActionAvailability;
  const previous = env.previousRelease;
  if (inProgress) rollback = text(`Roll back: not available. ${busy}`);
  else if (!previous) rollback = text('Roll back: not available. This environment has no previous release yet.');
  else if (previous.imageRemoved) rollback = text(`Roll back: not available. The previous release’s image (${previous.tag}) was removed from this computer.`);
  else rollback = { kind: 'shown', tag: previous.tag };

  let stop: ActionAvailability = HIDDEN;
  if (running || env.status === 'deploying') stop = inProgress ? text(`Stop: not available. ${busy}`) : SHOWN;

  let start: ActionAvailability = HIDDEN;
  if (env.status === 'stopped' && env.currentRelease) {
    if (inProgress) start = text(`Start: not available. ${busy}`);
    else if (env.currentRelease.imageRemoved) start = text('Start: not available. Its release’s image was removed; deploy a release instead.');
    else if (!ctx.slotFree) start = text('Start: not available. No free environment slot.');
    else start = SHOWN;
  }

  const roleNote = mayDeploy ? null : 'Only owners deploy to production in this organization. You can still roll back, stop and start it.';
  return { deploy, rollback, stop, start, inProgress, roleNote };
}
