import type { DeploymentAction, DeploymentPhase, DeploymentStatus, EnvironmentHealth, EnvironmentListResponse, EnvironmentStatus } from '@aico/shared';
import { formatDateTime } from '../format';
import type { StatusBadge } from '../projects/format';

/**
 * The Phase 6 environment and deployment vocabulary (ux spec §1.4, §1.7, §6.1). Status and health are two words that
 * never merge into one colour; stopped, failed and unhealthy never read alike. Unknown values show as themselves.
 */

function lookup<K extends string, V>(map: Record<K, V>, value: string): V | undefined {
  return Object.hasOwn(map, value) ? map[value as K] : undefined;
}

export const environmentWord = (name: string): string => (name === 'staging' ? 'Staging' : name === 'production' ? 'Production' : name);
export const environmentLower = (name: string): string => environmentWord(name).toLowerCase();

const STATUS: Record<EnvironmentStatus, StatusBadge> = {
  empty: { label: 'Nothing deployed', variant: 'outline' },
  deploying: { label: 'Deploying', variant: 'outline' },
  running: { label: 'Running', variant: 'neutral' },
  stopped: { label: 'Stopped', variant: 'neutral' },
  failed: { label: 'Failed', variant: 'destructive' },
};
export const environmentStatusBadge = (status: string): StatusBadge => lookup(STATUS, status) ?? { label: status, variant: 'neutral' };

const HEALTH: Record<EnvironmentHealth, StatusBadge> = {
  healthy: { label: 'Healthy', variant: 'success' },
  unhealthy: { label: 'Unhealthy', variant: 'destructive' },
  unknown: { label: 'Not checked yet', variant: 'outline' },
};
export const environmentHealthBadge = (health: string): StatusBadge => lookup(HEALTH, health) ?? { label: health, variant: 'neutral' };

const ACTION: Record<DeploymentAction, { word: string; ing: string }> = {
  deploy: { word: 'Deploy', ing: 'Deploying' },
  rollback: { word: 'Roll back', ing: 'Rolling back' },
  stop: { word: 'Stop', ing: 'Stopping' },
  start: { word: 'Start', ing: 'Starting' },
};
export const deploymentActionWord = (action: string): string => lookup(ACTION, action)?.word ?? action;
export const deploymentActionIng = (action: string): string => lookup(ACTION, action)?.ing ?? action;

/** "deploy v0.1.0", "roll back to v0.1.0", "stop", "start v0.1.0 again" (§1.7). */
export function actionInSentence(action: string, tag: string | null): string {
  switch (action) {
    case 'deploy':
      return tag ? `deploy ${tag}` : 'deploy';
    case 'rollback':
      return tag ? `roll back to ${tag}` : 'roll back';
    case 'stop':
      return 'stop';
    case 'start':
      return tag ? `start ${tag} again` : 'start';
    default:
      return action;
  }
}

/** The "By" cell (§1.7): the member's name, "Release pipeline", or "Worker restart" with an sr-only explanation. */
export function deploymentByWord(input: { trigger: string; requestedBy: { name: string } | null }): { text: string; sr?: string } {
  if (input.trigger === 'manual') return { text: input.requestedBy?.name ?? 'A member' };
  if (input.trigger === 'reconcile') return { text: 'Worker restart', sr: ' (automatic repair after the worker restarted)' };
  if (input.trigger === 'release_pipeline') return { text: 'Release pipeline' };
  return { text: input.trigger };
}

const DEPLOYMENT_STATUS: Record<Exclude<DeploymentStatus, 'waiting'>, StatusBadge> = {
  awaiting_approval: { label: 'Waiting for approval', variant: 'warning' },
  queued: { label: 'Queued', variant: 'outline' },
  running: { label: 'In progress', variant: 'outline' },
  succeeded: { label: 'Succeeded', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
  rolled_back: { label: 'Rolled back automatically', variant: 'destructive' },
  cancelled: { label: 'Cancelled', variant: 'neutral' },
  rejected: { label: 'Rejected', variant: 'neutral' },
};
/** `waiting` reads "Waiting for a window" with a `notBefore`, "Waiting: frozen" without one (a freeze holds it). */
export function deploymentStatusBadge(status: string, ctx: { notBefore?: string | null } = {}): StatusBadge {
  if (status === 'waiting') return { label: ctx.notBefore ? 'Waiting for a window' : 'Waiting: frozen', variant: 'warning' };
  return lookup(DEPLOYMENT_STATUS, status) ?? { label: status, variant: 'neutral' };
}
export const deploymentStatusWord = (status: string, ctx: { notBefore?: string | null } = {}): string => deploymentStatusBadge(status, ctx).label.toLowerCase();

const PHASE: Record<DeploymentPhase, string> = {
  starting: 'Starting the new version',
  health: 'Health check',
  probes: 'Platform checks',
  smoke: 'Smoke tests',
  switching: 'Switching traffic',
  draining: 'Stopping the old version',
};
export const deploymentPhaseWord = (phase: string): string => lookup(PHASE, phase) ?? phase;

/** The steps a running operation shows (§9.3): deploy staging all six, production no smoke, stop none (one "Stopping"). */
export function actionPhases(action: string, environment: string): DeploymentPhase[] {
  if (action === 'stop') return [];
  if (action === 'deploy' && environment === 'staging') return ['starting', 'health', 'probes', 'smoke', 'switching', 'draining'];
  return ['starting', 'health', 'probes', 'switching', 'draining'];
}

const PENDING_STATUSES = new Set(['awaiting_approval', 'waiting', 'queued', 'running']);
export const isActiveDeployment = (status: string): boolean => PENDING_STATUSES.has(status);
/** Queued or running: one operation at a time, every action of that environment waits (V-13). */
export const isOperationInProgress = (status: string | null | undefined): boolean => status === 'queued' || status === 'running';

/** The REQ-130 stop: staging stopped by the release pipeline after a production release (§1.4). */
export function isReleaseStop(environment: string, last: { action: string; trigger: string } | null | undefined): boolean {
  return environment === 'staging' && last?.action === 'stop' && last.trigger === 'release_pipeline';
}

export interface EnvironmentSentenceInput {
  name: string;
  status: string;
  health: string;
  currentTag: string | null;
  lastDeployment: { action: string; trigger: string; finishedAt?: string | null; createdAt?: string } | null;
  /** The tag production received when the REQ-130 stop happened (the release the project released). */
  productionTag?: string | null;
  /** Who stopped it (a manual stop's requester), when the page knows. */
  stoppedBy?: string | null;
  activeAction?: string | null;
  activePhase?: string | null;
  /** Production: the release policy promotes verified releases without approval (`never`/`risk_accepted` without risk). */
  autoPromote?: boolean;
}

/** The status sentence of a card and of the detail page (§1.4), first match. */
export function environmentSentence(input: EnvironmentSentenceInput): string {
  const tag = input.currentTag;
  switch (input.status) {
    case 'running':
      if (input.health === 'healthy') return `Serving ${tag ?? 'its release'} and answering health checks.`;
      if (input.health === 'unhealthy')
        return `Serving ${tag ?? 'its release'}, but the last 3 health checks failed. Nothing is redeployed automatically: roll back, or stop and start it.`;
      return `Serving ${tag ?? 'its release'}. The first health check runs within a minute.`;
    case 'deploying': {
      if (input.activeAction === 'stop') return 'Stopping.';
      const ing = deploymentActionIng(input.activeAction ?? 'deploy');
      const phase = input.activePhase ? deploymentPhaseWord(input.activePhase) : 'Starting';
      return tag ? `${ing}: ${phase}. ${tag} keeps serving until the switch.` : `${ing}: ${phase}.`;
    }
    case 'stopped': {
      if (isReleaseStop(input.name, input.lastDeployment)) {
        return `Stopped automatically when ${input.productionTag ?? 'the release'} went to production, so it doesn’t hold an environment slot. It starts again for the next release candidate. Its release is kept, so it can be started now.`;
      }
      const last = input.lastDeployment;
      const who = input.stoppedBy ?? (last && last.trigger !== 'manual' ? 'the system' : 'an owner or admin');
      const at = last?.finishedAt ?? last?.createdAt;
      const when = at ? ` ${formatDateTime(at)}` : '';
      const kept = tag ? ` Its release (${tag}) is kept.` : '';
      return `Stopped by ${who}${when}. Its address doesn’t answer until it’s started.${kept}`;
    }
    case 'failed':
      return 'The first production deploy failed its check after the switch, and there was no earlier release to go back to, so nothing is served. Deploy a verified release to recover.';
    case 'empty':
      return input.name === 'staging'
        ? 'Nothing has been deployed here yet. The release pipeline deploys each candidate here.'
        : `Nothing has been deployed here yet. Verified releases are promoted here ${input.autoPromote ? 'automatically' : 'after approval'} under the release policy.`;
    default:
      return input.status;
  }
}

/** A failed deployment's sentence (§1.7); null when it has no failure detail. */
export function deploymentFailureSentence(input: { failureDetail: string | null; tag?: string | null; currentTag?: string | null }): string | null {
  const kept = input.currentTag ? `${input.currentTag} kept serving.` : 'Nothing kept serving.';
  switch (input.failureDetail) {
    case null:
    case undefined:
      return null;
    case 'interrupted':
      return 'The worker stopped during this operation. When it restarted, the environment was put back to the release the system had recorded as current.';
    case 'release_image_missing':
      return `The image of ${input.tag ?? 'this release'} was no longer on this computer, so nothing changed. Releases older than the newest three are removed to save space unless an environment uses them.`;
    case 'deploy_infrastructure':
      return 'Podman or the environment’s port failed on this computer, not the app. Nothing changed. Try again; if it repeats, check the worker log.';
    case 'ports_exhausted':
      return 'Every port in the environment range is in use. Widen WORKER_ENV_PORT_RANGE on the worker, then try again.';
    case 'capacity':
      return 'No environment slot was free on this computer, so nothing changed. Stop another environment, then try again.';
    case 'health_failed':
      return `The new version failed the health check, so traffic never switched. ${kept}`;
    case 'probes_failed':
      return `The new version failed the platform checks, so traffic never switched. ${kept}`;
    case 'smoke_failed':
      return `The new version failed the smoke tests, so traffic never switched. ${kept}`;
    case 'post_switch_failed':
      return `The new version failed its check after the switch, so production went back to ${input.currentTag ?? 'serving nothing'} automatically.`;
    default:
      return `It failed. Details: ${input.failureDetail}`;
  }
}

/** "Waiting: Deploy v0.1.0 — waiting for approval" (§7 item 5). */
export function pendingLine(input: { action: string; status: string; tag: string | null; notBefore?: string | null; windowText?: string | null }): string {
  const what = `${deploymentActionWord(input.action)}${input.tag ? ` ${input.tag}` : ''}`;
  let why: string;
  if (input.status === 'awaiting_approval') why = 'waiting for approval';
  else if (input.status === 'waiting') why = input.notBefore ? `waiting for the next window${input.windowText ? `, ${input.windowText}` : ''}` : 'frozen';
  else if (input.status === 'running') why = 'in progress';
  else why = 'queued';
  return `Waiting: ${what} — ${why}`;
}

/**
 * Everything the pages say about capacity, from one place (§6.1 as amended by V-27, §1.2 `waiting_for_capacity`,
 * §16): built from the GET /environments `capacity`, which counts this organization's environments against its quota
 * and says whether another may start (`available`: the computer has a slot and the organization is under its quota).
 * No host-wide count exists, so other organizations are never counted or named.
 */
export type EnvironmentCapacity = EnvironmentListResponse['capacity'];

export interface CapacityView {
  full: boolean;
  slotFree: boolean;
  /** The muted line: "1 of 4 environment slots for this organization are in use." */
  line: string;
  /** The full alert's title. */
  title: string;
  /** The full alert's first sentence: which limit is reached. */
  reason: string;
  /** "(1 of 4 for this organization in use)" for the Start dialog. */
  inUse: string;
  /** The clause of the release phase sentence. */
  waiting: string;
}

export function capacityView(capacity: EnvironmentCapacity): CapacityView {
  const { available, organizationRunning: running, organizationMax: max } = capacity;
  const share = `${running} of ${max}`;
  const counted = `${share} ${max === 1 ? 'environment slot for this organization is' : 'environment slots for this organization are'} in use`;
  const hostFull = !available && running < max;
  return {
    full: !available,
    slotFree: available,
    line: `${counted}.`,
    title: hostFull ? 'No free environment slot on this computer' : `No free environment slot (${share} for this organization in use)`,
    reason: hostFull ? 'Every environment slot on this computer is taken.' : 'This organization already runs as many environments as it may.',
    inUse: `(${share} for this organization in use)`,
    waiting: hostFull ? 'every environment slot on this computer is taken' : counted,
  };
}

/** ENVIRONMENT_CAPACITY (§16, V-27): which limit its details report (`limit`: the organization's quota or the computer's). */
export function capacityErrorMessage(details: unknown): string {
  const d = typeof details === 'object' && details !== null ? (details as Record<string, unknown>) : {};
  if (d.reason === 'ports_exhausted') {
    return 'Every port reserved for environments is in use. The worker’s port range (WORKER_ENV_PORT_RANGE) has to be widened by whoever runs it.';
  }
  const max = typeof d.max === 'number' ? d.max : null;
  if (d.limit === 'organization') {
    return `No free environment slot: this organization already runs ${max ?? 'as many'} environments${max === null ? ' as it may' : ', its limit'}. Stop one, then try again.`;
  }
  return `No free environment slot on this computer${max === null ? '' : `: all ${max} are taken`}. Try again when one frees up, or stop one of this organization’s environments.`;
}
