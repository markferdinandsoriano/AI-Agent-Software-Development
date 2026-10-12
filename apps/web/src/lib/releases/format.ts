import { RELEASE_FIX_TASK_PREFIX, type ReleasePhase, type ReleaseStatus, type ReleaseVerdict, type WaitingFor } from '@aico/shared';
import type { StatusBadge } from '../projects/format';
import { blockScope, plural } from '../quality/format';
import { branchOr, latestOf, stepLabel } from '../repositories/format';
import { formatResetUtc, providerWord, windowSentence } from '../usage/format';

/**
 * The Phase 6 release vocabulary (ux spec §1.1–1.3, §1.6, §1.8, §1.11). Every status, phase and verdict is a word
 * first; colour only reinforces. Unknown values (a newer API) show as their raw value. Nothing here estimates: each
 * sentence is built from recorded facts, and a fact the page doesn't have is left out rather than guessed.
 */

function lookup<K extends string, V>(map: Record<K, V>, value: string): V | undefined {
  return Object.hasOwn(map, value) ? map[value as K] : undefined;
}

const RELEASE_STATUS: Record<ReleaseStatus, StatusBadge> = {
  building: { label: 'Building', variant: 'outline' },
  build_failed: { label: 'Build failed', variant: 'destructive' },
  verifying: { label: 'Verifying', variant: 'outline' },
  verification_failed: { label: 'Verification failed', variant: 'destructive' },
  verified: { label: 'Verified', variant: 'success' },
  released: { label: 'Released', variant: 'success' },
  rejected: { label: 'Rejected', variant: 'destructive' },
  superseded: { label: 'Superseded', variant: 'neutral' },
  cancelled: { label: 'Cancelled', variant: 'neutral' },
  abandoned: { label: 'Abandoned', variant: 'neutral' },
};
export const releaseStatusBadge = (status: string): StatusBadge => lookup(RELEASE_STATUS, status) ?? { label: status, variant: 'neutral' };
/** "verified", "build failed": a status inside a sentence. */
export const releaseStatusWord = (status: string): string => releaseStatusBadge(status).label.toLowerCase();

/** The filter order (§4.1): in flight first, then outcomes. */
export const RELEASE_STATUS_FILTER_ORDER: readonly ReleaseStatus[] = [
  'building',
  'verifying',
  'verified',
  'released',
  'build_failed',
  'verification_failed',
  'rejected',
  'superseded',
  'abandoned',
  'cancelled',
];

/** Statuses whose pipeline is still moving (the phase line shows). */
export const IN_FLIGHT_STATUSES: readonly string[] = ['building', 'verifying', 'verified'];

export interface PhaseContext {
  freezeActive?: boolean;
  freezeReason?: string | null;
  /** "Mon 22:00 UTC" (the UTC part; the local part is appended by the page after hydration). */
  nextWindow?: string | null;
  fixRound?: number;
  maxFixRounds?: number | null;
  /** The capacity clause from `capacityView(...).waiting`. */
  capacity?: string;
  sha7?: string;
  previousTag?: string | null;
  finalTag?: string | null;
  securityReview?: boolean;
  qaVerification?: boolean;
  approverRole?: 'ADMIN' | 'OWNER';
  askedBecause?: string | null;
  askedCount?: number;
  /** Phase 7 (REQ-47): what a release in `waiting_for_usage_window` waits for, and the clock for its reset time. */
  waitingFor?: WaitingFor | null;
  now?: Date;
}

const PHASE_SHORT: Record<Exclude<ReleasePhase, 'waiting_for_window' | 'fixing'>, string> = {
  checks: 'Release checks',
  packaging: 'Building the image',
  deploying_staging: 'Deploying to staging',
  smoke: 'Smoke tests',
  reviewing: 'Security and QA reviews',
  awaiting_approval: 'Waiting for a production decision',
  waiting_for_capacity: 'Waiting for a free slot',
  waiting_for_usage_window: 'Waiting for a usage window',
  deploying_production: 'Deploying to production',
  finalizing: 'Recording the release',
};

/** The short phase word for lists, the board and the project page (§1.2). */
export function phaseShort(phase: string, ctx: PhaseContext = {}): string {
  if (phase === 'waiting_for_window') return ctx.freezeActive ? 'Waiting: deploys frozen' : 'Waiting for a deploy window';
  if (phase === 'fixing') return ctx.fixRound ? `Fix round ${ctx.fixRound}` : 'Fix round';
  return lookup(PHASE_SHORT, phase) ?? phase;
}

export const approverWords = (role: 'ADMIN' | 'OWNER' | undefined): string => (role === 'OWNER' ? 'an owner' : 'an owner or admin');
export const approverPlural = (role: 'ADMIN' | 'OWNER' | undefined): string => (role === 'OWNER' ? 'owner' : 'owner or admin');

/** The phase sentence of the release detail and the project page (§1.2); null for an unknown phase. */
export function phaseSentence(phase: string, ctx: PhaseContext = {}): string | null {
  const commit = ctx.sha7 ? ` on commit ${ctx.sha7}` : '';
  switch (phase) {
    case 'checks':
      return `Install, build, lint, test and the dependency audit are running${commit}.`;
    case 'packaging':
      return 'Checks passed. The release image is being built (no code from the repository runs during the build).';
    case 'deploying_staging':
      return 'Starting the new version on staging beside the current one. Staging switches only if the checks pass.';
    case 'smoke':
      return 'The new version is up on staging; the template’s smoke tests are running against it.';
    case 'reviewing': {
      const security = ctx.securityReview ?? true;
      const qa = ctx.qaVerification ?? true;
      const who = security && qa ? 'The Security and QA agents are' : security ? 'The Security agent is' : qa ? 'The QA agent is' : 'The reviewers are';
      return `Staging now serves this candidate. ${who} reviewing it.`;
    }
    case 'fixing': {
      const round = ctx.fixRound ? ` (round ${ctx.fixRound}${ctx.maxFixRounds ? ` of ${ctx.maxFixRounds}` : ''})` : '';
      return `Blocking defects went to fix tasks${round}. A new candidate is cut when they merge.`;
    }
    case 'awaiting_approval': {
      const why = ctx.askedBecause ? `: ${askedBecauseSentence(ctx.askedBecause, ctx.askedCount ?? 0)}` : '';
      return `Verified. Production waits for ${approverWords(ctx.approverRole)} to approve${why}.`;
    }
    case 'waiting_for_window':
      if (ctx.freezeActive) return `Ready for production, but production deploys are frozen: “${ctx.freezeReason ?? ''}”. It deploys when the freeze is lifted.`;
      return ctx.nextWindow ? `Ready for production. It deploys at the next deploy window: ${ctx.nextWindow}.` : 'Ready for production. It deploys at the next deploy window.';
    case 'waiting_for_usage_window': {
      // Phase 7 ux §1.6: the reviews wait for a reviewer's subscription window, then continue on their own.
      const wait = ctx.waitingFor;
      return wait
        ? `Staging is ready. The reviews wait for the ${providerWord(wait.provider)} ${windowSentence(wait.window)} to reset at ${formatResetUtc(wait.resetsAt, ctx.now ?? new Date())}, then continue on their own.`
        : 'Staging is ready. The reviews wait for an AI subscription’s usage window to reset, then continue on their own.';
    }
    case 'waiting_for_capacity':
      return ctx.capacity
        ? `Waiting for a free environment slot: ${ctx.capacity}. It checks again every 5 minutes.`
        : 'Waiting for a free environment slot. It checks again every 5 minutes.';
    case 'deploying_production':
      return `Deploying to production. If the check after the switch fails, production goes back to ${ctx.previousTag ?? 'serving nothing'} automatically.`;
    case 'finalizing':
      return ctx.finalTag ? `Production serves it. The final tag ${ctx.finalTag} is being recorded.` : 'Production serves it. The final tag is being recorded.';
    default:
      return null;
  }
}

const VERDICT: Record<ReleaseVerdict, StatusBadge> = {
  passed: { label: 'Passed', variant: 'success' },
  risk: { label: 'Open findings', variant: 'warning' },
  failed: { label: 'Failed', variant: 'destructive' },
};
export const releaseVerdictBadge = (verdict: string): StatusBadge => lookup(VERDICT, verdict) ?? { label: verdict, variant: 'neutral' };

export const VERDICT_DECIDED = 'Decided by the system from the checks and the review findings, not by the agents.';

/** The clause after "Verified on staging." (§1.3); `open` is the count of open blocking findings. */
export function verdictClause(verdict: string, open: number): string | null {
  if (verdict === 'passed') return 'No blocking problem was found.';
  if (verdict === 'risk') {
    return `${plural(open, 'blocking finding is', 'blocking findings are')} still open after the fix rounds, so production needs an owner or admin to accept ${open === 1 ? 'it' : 'them'} with a reason.`;
  }
  return null;
}

/** Why production asks (§1.6); `always` with open blocking defects names both (§10.2 item 3). */
export function askedBecauseSentence(askedBecause: string, count: number, openBlocking = 0, reviewerFixed = 0): string {
  switch (askedBecause) {
    case 'always':
      return count > 0 || openBlocking > 0
        ? `the release policy asks for every production release, and ${plural(Math.max(count, openBlocking), 'blocking defect is', 'blocking defects are')} still open`
        : 'the release policy asks for approval of every production release';
    case 'accepted_risk': {
      // `count`: accepted or won't-fix defects; `reviewerFixed`: high or critical release defects only a reviewer reported
      // fixed (S6-11, V-29). Without either count the sentence names every kind of risk in scope.
      const accepted = count > 0 ? `${plural(count, 'defect was', 'defects were')} accepted or marked won’t fix in this release’s scope` : null;
      const fixed = reviewerFixed > 0 ? `${plural(reviewerFixed, 'high-severity release defect was', 'high-severity release defects were')} reported fixed only by a release reviewer, not confirmed by a check` : null;
      if (accepted && fixed) return `${accepted}, and ${fixed}`;
      return accepted ?? fixed ?? 'defects in this release’s scope were accepted, marked won’t fix, or reported fixed only by a release reviewer';
    }
    case 'open_release_defects':
      return `${plural(count, 'blocking defect is', 'blocking defects are')} still open`;
    default:
      return askedBecause;
  }
}

/** `sha256:` plus the first 12 hex characters (§0.2). */
export const formatImageId = (imageId: string): string => imageId.slice(0, 'sha256:'.length + 12);

const MB = 1024 * 1024;
/** "5.3 MB" under 10 MB, "42 MB" above (§5.8). */
export function formatImageSize(bytes: number): string {
  const mb = bytes / MB;
  return mb < 10 ? `${mb.toFixed(1)} MB` : `${Math.round(mb)} MB`;
}

/** "v0.1.0, candidate 2" inside a sentence (§0.2). */
export const candidateWords = (version: string, candidate: number): string => `v${version}, candidate ${candidate}`;

/** The round of a release fix task from its key `release-fix-<round>-<role>` (§1.12 fallback); null otherwise. */
export function fixRoundOfKey(key: string | null | undefined): number | null {
  if (!key || !key.startsWith(RELEASE_FIX_TASK_PREFIX)) return null;
  const match = /^release-fix-(\d+)-/.exec(key);
  return match ? Number(match[1]) : null;
}

/** "First release." / "Minor release: …" / "Patch release: …" from the version (ADR 0016 version rule). */
export function versionRule(version: string): string {
  if (version === '0.1.0') return 'First release.';
  const patch = Number(version.split('.')[2] ?? '0');
  return patch > 0 ? 'Patch release: every change is a release fix.' : 'Minor release: includes new work.';
}

// Release reviews (§1.8) ---------------------------------------------------------------------------------------

export const releaseReviewHeading = (kind: string): string =>
  kind === 'security_readiness' ? 'Security release review' : kind === 'qa_verification' ? 'QA release verification' : kind;
export const releaseReviewShort = (kind: string): string => (kind === 'security_readiness' ? 'Security' : kind === 'qa_verification' ? 'QA' : kind);

export function releaseReviewVerdictLine(input: { verdict: string; skipReason: string | null; blocking: number; block: string | null }): string {
  switch (input.verdict) {
    case 'passed':
      return `No finding at or above ${input.block ? blockScope(input.block) : 'the blocking severity'}.`;
    case 'changes_requested':
      return `${plural(input.blocking, 'blocking finding', 'blocking findings')}.`;
    case 'skipped':
      return 'Turned off in the release policy when this candidate was cut.';
    case 'error':
      return 'The agent’s review was invalid even after one correction, so it wasn’t used.';
    default:
      return '';
  }
}

const CRITERION: Record<string, string> = {
  verified: 'Verified',
  partially_verified: 'Partly verified',
  not_verified: 'Not verified — recorded as missing verification',
  not_testable: 'Can’t be verified automatically',
};
export const criterionStatusWord = (status: string): string => lookup(CRITERION, status) ?? status;

const EVIDENCE: Record<string, string> = { smoke_test: 'Smoke test', unit_test: 'Unit test', test_case: 'Test case', code: 'Code' };
export const evidenceKindWord = (kind: string): string => lookup(EVIDENCE, kind) ?? kind;

const RELEASE_CATEGORIES: Record<string, string> = {
  release_configuration: 'Release configuration',
  missing_verification: 'Missing verification',
  failing_behaviour: 'Behaviour doesn’t match the requirement',
  regression_risk: 'Regression risk',
  smoke_gap: 'Smoke test gap',
};
/** Release-only category words; null so the caller falls back to the Phase 5 words. */
export const releaseCategoryWord = (category: string): string | null => lookup(RELEASE_CATEGORIES, category) ?? null;

// Run failures (§1.11) and project outcome (§11.4) --------------------------------------------------------------

export interface ReleaseFailureInput {
  failureDetail: string | null | undefined;
  sha7?: string | null;
  step?: string | null;
  fixRound?: number | null;
  maxFixRounds?: number | null;
  decidedBy?: string | null;
  reason?: string | null;
  previousTag?: string | null;
  finalTag?: string | null;
  reviewer?: 'Security' | 'QA' | null;
  manage?: boolean;
  /** ADR 0020: the branch releases are cut from; "the target branch" when unknown (GitHub ux §13 #10–12). */
  targetBranch?: string | null;
}

/** "Why it failed:" text for a release run's failure detail (§1.11); null for details that aren't release ones. */
export function releaseFailureText(input: ReleaseFailureInput): string | null {
  switch (input.failureDetail) {
    case 'release_build_failed': {
      const step = input.step ? ` (${stepLabel(input.step)})` : '';
      const commit = input.sha7 ? ` at commit ${input.sha7}` : '';
      const target = branchOr(input.targetBranch);
      const base = `The release checks or the image build failed on ${target}${commit}${step}. The merged changes don’t build or pass together, and no agent repairs ${target} by itself. Nothing was deployed.`;
      return input.manage ? `${base} Fix ${target}, then retry the release task.` : base;
    }
    case 'verification_failed': {
      const rounds = input.fixRound !== null && input.fixRound !== undefined && input.maxFixRounds !== null && input.maxFixRounds !== undefined ? ` (${input.fixRound} of ${input.maxFixRounds})` : '';
      return `Smoke tests still failed on staging after the fix rounds${rounds}. Staging kept serving its earlier release. Retrying starts a new release with fresh fix rounds.`;
    }
    case 'release_rejected': {
      const who = input.decidedBy ?? 'Someone';
      const reason = input.manage && input.reason ? `: “${input.reason}”` : '';
      return `${who} rejected the production release${reason}. The candidate stays on staging. Retrying cuts a new candidate from ${latestOf(input.targetBranch)}.`;
    }
    case 'production_deploy_failed':
      return `Production failed its check after the switch and went back to ${input.previousTag ?? 'serving nothing'} automatically. The release is still verified; retrying deploys it again.`;
    case 'deploy_infrastructure':
      return 'Podman or an environment port failed on this computer, not the app. Nothing was switched. Retrying runs the release again.';
    case 'release_image_missing':
      return 'The release image was removed from this computer before it could be deployed. Retrying builds a new candidate.';
    default:
      return null;
  }
}

const FAILURE_SHORT: Record<string, string | ((target: string) => string)> = {
  release_build_failed: (target) => `${target} didn’t build or pass its checks`,
  verification_failed: 'smoke tests kept failing on staging',
  release_rejected: 'it was rejected for production',
  production_deploy_failed: 'production failed its check and rolled back',
  deploy_infrastructure: 'Podman or an environment port failed on this computer',
  release_image_missing: 'the release image was removed',
};
/** The short reason of a failed release (§11.4, §12), naming the target branch when known. */
export function releaseFailureShort(detail: string | null | undefined, targetBranch?: string | null): string | null {
  const entry = detail ? lookup(FAILURE_SHORT, detail) : undefined;
  if (entry === undefined) return null;
  return typeof entry === 'function' ? entry(branchOr(targetBranch)) : entry;
}

/** The detail header's status sentence (§1.1); facts the page doesn't have (a successor's tag) are left out. */
export function releaseStatusSentence(input: {
  status: string;
  sha7: string;
  fixRound: number;
  maxFixRounds: number | null;
  finalTag: string | null;
  inProduction: boolean;
  releasedAt: string | null;
  productionTag: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  formatDate: (iso: string) => string;
  targetBranch?: string | null;
}): string {
  const date = (iso: string | null) => (iso ? input.formatDate(iso) : '');
  switch (input.status) {
    case 'building':
      return `Being built: release checks and the image run on commit ${input.sha7}.`;
    case 'build_failed':
      return `The release checks or the image build failed on commit ${input.sha7}, so nothing was deployed. No agent can repair ${branchOr(input.targetBranch)} by itself: an owner or admin retries the release after fixing it.`;
    case 'verifying':
      return 'On staging for verification.';
    case 'verification_failed': {
      const r = input.fixRound;
      const rounds = input.maxFixRounds !== null ? `${r} of ${input.maxFixRounds} fix ${input.maxFixRounds === 1 ? 'round' : 'rounds'}` : `${plural(r, 'fix round', 'fix rounds')}`;
      return `Smoke tests still failed after ${rounds}, so this candidate can’t go to production. Staging still serves the release it had before.`;
    }
    case 'verified':
      return 'Verified on staging.';
    case 'released':
      if (input.inProduction) return `Released: in production as ${input.finalTag ?? 'this release'}${input.releasedAt ? ` since ${date(input.releasedAt)}` : ''}.`;
      return `Released ${date(input.releasedAt)}; production now runs ${input.productionTag ?? 'another release'}.`.replace('Released ;', 'Released;');
    case 'rejected':
      return `${input.decidedBy ?? 'Someone'} rejected this release for production${input.decidedAt ? ` ${date(input.decidedAt)}` : ''}. It stays on staging for inspection.`;
    case 'superseded':
      return 'Replaced by a newer candidate of the same version, cut after a fix round or released.';
    case 'cancelled':
      return 'Cancelled with its project. Environments keep the release they served.';
    case 'abandoned':
      return 'Interrupted before it finished (the worker stopped or the run timed out). The next attempt cut a new candidate.';
    default:
      return '';
  }
}
