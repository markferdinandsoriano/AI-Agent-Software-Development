import type { CheckRun, ReleaseDetail } from '@aico/shared';
import { formatDateTime } from '../format';

/**
 * The seven pipeline steps of a release (Phase 6 ux §5.2 item 3), derived from recorded data only: status, phase, the
 * candidate's check runs, its staging and production deployments, reviews and approval. A step with no record reads
 * "Not started" — never "Passed". `failedIndex` is the step that ended the release, if one did.
 */

export interface PipelineStep {
  label: string;
  state: string;
  /** The step in progress or waiting (rendered `font-medium`, like every state; marks the current one for readers). */
  current: boolean;
  failed: boolean;
}

export interface PipelineContext {
  freezeActive?: boolean;
  /** "Mon 22:00 UTC" for the next window. */
  nextWindow?: string | null;
}

const CHECK_PHASE_STEPS = ['install', 'build', 'lint', 'test', 'audit'] as const;
const stopping = (status: string) => status === 'failed' || status === 'timed_out';

function latestByStep(runs: readonly CheckRun[]): Map<string, CheckRun> {
  const map = new Map<string, CheckRun>();
  for (const run of [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) map.set(run.step, run);
  return map;
}

export function releasePipeline(release: ReleaseDetail, ctx: PipelineContext = {}): { steps: PipelineStep[]; failedIndex: number | null } {
  const { status, phase } = release;
  const runs = latestByStep(release.checkRuns.filter((run) => run.headSha === release.commitSha));
  const max = release.policy?.maxFixRounds ?? null;
  const staging = release.deployments.find((d) => d.environmentName === 'staging' && d.action === 'deploy' && d.release?.id === release.id);
  const production = release.deployments.find((d) => d.environmentName === 'production' && (d.action === 'deploy' || d.action === 'rollback') && d.release?.id === release.id);
  const atOrAfterProduction = phase === 'deploying_production' || phase === 'finalizing' || status === 'released';

  // 1. Release checks.
  const checkRows = CHECK_PHASE_STEPS.map((step) => runs.get(step)).filter((run): run is CheckRun => run !== undefined);
  let checks = 'Not started';
  if (checkRows.some((run) => stopping(run.status))) checks = 'Failed';
  else if (checkRows.some((run) => run.status === 'error')) checks = status === 'build_failed' ? 'Failed' : 'Couldn’t run (retrying)';
  else if (checkRows.length === CHECK_PHASE_STEPS.length || (phase !== 'checks' && (runs.has('package') || release.image.imageId))) checks = 'Passed';
  else if (phase === 'checks' || (status === 'building' && phase === null)) checks = 'Running';

  // 2. Image.
  const pkg = runs.get('package');
  let image = 'Not started';
  if (pkg && (stopping(pkg.status) || pkg.status === 'error')) image = 'Failed';
  else if (release.image.imageId || pkg?.status === 'passed') image = 'Built';
  else if (phase === 'packaging') image = 'Building';

  // 3. Staging deploy and smoke tests.
  const smoke = release.verification.smoke;
  let stagingState = 'Not started';
  if (staging && (staging.status === 'failed' || staging.status === 'rolled_back')) stagingState = 'Failed (staging unchanged)';
  else if (smoke === 'failed' && phase !== 'smoke' && phase !== 'deploying_staging') stagingState = 'Failed (staging unchanged)';
  else if (phase === 'deploying_staging' || phase === 'smoke') stagingState = 'Deploying';
  else if (smoke === 'skipped' && (staging?.status === 'succeeded' || release.verification.probes === 'passed')) stagingState = 'Smoke tests skipped (older project template), checks passed';
  else if (smoke === 'passed' || staging?.status === 'succeeded') stagingState = 'Passed';
  else if (phase === 'waiting_for_capacity' && status === 'building') stagingState = 'Waiting for a free slot';

  // 4. Reviews.
  const verdicts = [release.verification.securityReview, release.verification.qaVerification].filter((v): v is NonNullable<typeof v> => v !== null);
  const policyOff = release.policy !== null && !release.policy.securityReview && !release.policy.qaVerification;
  let reviews = 'Not started';
  if (phase === 'reviewing') reviews = 'Running';
  // Phase 7 (REQ-47): a reviewer's subscription window is exhausted; the reviews continue after the reset.
  else if (phase === 'waiting_for_usage_window') reviews = 'Waiting for a usage window';
  else if (policyOff || (verdicts.length > 0 && verdicts.every((v) => v === 'skipped'))) reviews = 'Off by policy';
  else if (verdicts.includes('changes_requested')) reviews = 'Blocking findings';
  else if (verdicts.includes('error')) reviews = 'Couldn’t complete';
  else if (verdicts.length > 0) reviews = 'Passed';

  // 5. Fix round.
  let fix = 'Not needed';
  if (max === 0) fix = 'Off (0 rounds)';
  else if (phase === 'fixing') fix = `Round ${release.fixRound + 1}${max !== null ? ` of ${max}` : ''} in progress`;
  else if (release.fixRound > 0) fix = `Used ${release.fixRound}${max !== null ? ` of ${max}` : ''}`;

  // 6. Production decision.
  const approval = release.approval;
  let decision = 'Not started';
  if (approval?.status === 'pending') decision = 'Waiting for a decision';
  else if (approval?.status === 'approved') decision = `Approved by ${approval.decidedBy?.name ?? 'someone'}`;
  else if (approval?.status === 'rejected') decision = `Rejected by ${approval.decidedBy?.name ?? 'someone'}`;
  else if (approval?.status === 'cancelled') decision = 'Withdrawn';
  else if (atOrAfterProduction || phase === 'waiting_for_window' || (phase === 'waiting_for_capacity' && status === 'verified') || production) decision = 'Not needed (policy)';

  // 7. Production.
  let prod = 'Not started';
  if (production?.status === 'rolled_back' || (production?.status === 'failed' && production.failureDetail === 'post_switch_failed')) {
    prod = `Failed, rolled back to ${production.fromRelease?.tag ?? 'nothing'}`;
  } else if (release.inProduction) {
    const since = release.releasedAt ?? production?.finishedAt ?? null;
    prod = since ? `In production since ${formatDateTime(since)}` : 'In production';
  } else if (status === 'released') {
    prod = release.releasedAt ? `Released ${formatDateTime(release.releasedAt)}` : 'Released';
  } else if (phase === 'deploying_production' || phase === 'finalizing') prod = 'Deploying';
  else if (phase === 'waiting_for_window') prod = ctx.freezeActive ? 'Waiting: deploys frozen' : `Waiting for a window${ctx.nextWindow ? ` (${ctx.nextWindow})` : ''}`;
  else if (phase === 'waiting_for_capacity' && status === 'verified') prod = 'Waiting for a free slot';

  const entries: [string, string][] = [
    ['Release checks', checks],
    ['Image', image],
    ['Staging deploy and smoke tests', stagingState],
    ['Security and QA reviews', reviews],
    ['Fix round', fix],
    ['Production decision', decision],
    ['Production', prod],
  ];
  const isFailed = (state: string) => state.startsWith('Failed') || state.startsWith('Rejected');
  const isCurrent = (state: string) =>
    state === 'Running' || state === 'Building' || state === 'Deploying' || state.startsWith('Waiting') || state.endsWith('in progress') || state.startsWith('Couldn’t run');
  const steps = entries.map(([label, state]) => ({ label, state, current: isCurrent(state), failed: isFailed(state) }));
  const index = steps.findIndex((step) => step.failed);
  // A rolled-back production deploy keeps the release verified; a rejected decision or failed checks end it.
  return { steps, failedIndex: index < 0 ? null : index };
}
