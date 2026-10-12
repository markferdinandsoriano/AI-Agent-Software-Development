import Link from 'next/link';
import type { EnvironmentSummary, ReleaseDetail } from '@aico/shared';
import { isServing } from '@/components/environments/environment-card';
import { formatDateTime } from '@/lib/format';
import { environmentWord } from '@/lib/environments/format';
import { taskAnchorId } from '@/lib/projects/format';
import { releasePipeline } from '@/lib/releases/pipeline';
import { IN_FLIGHT_STATUSES, type PhaseContext, phaseSentence, releaseStatusSentence, verdictClause } from '@/lib/releases/format';
import { deploymentLogHref } from '@/lib/releases/download-proxy';
import { EnvironmentAddress, LINK, Tag } from './parts';
import { ReleaseReviews, type ReleaseReviewDocument } from './release-reviews';

export const RELEASE_STATUS_HEADING_ID = 'status-heading';
export const VERIFICATION_HEADING_ID = 'verification-heading';

function EnvironmentLine({ release, env, name }: { release: ReleaseDetail; env: EnvironmentSummary | undefined; name: 'staging' | 'production' }) {
  let state;
  if (!env || env.status === 'empty') state = 'Nothing deployed';
  else if (env.currentRelease?.id === release.id && env.status !== 'stopped' && env.status !== 'failed') {
    state = (
      <span className="grid gap-1">
        <span>Serving this release</span>
        <EnvironmentAddress url={env.url} serving={isServing(env)} projectName={release.project.name} environment={name} />
      </span>
    );
  } else if (env.status === 'stopped') state = 'Stopped';
  else if (env.currentRelease) {
    state = (
      <>
        Serving{' '}
        <Link href={`/releases/${env.currentRelease.id}`} className={LINK}>
          <Tag>{env.currentRelease.tag}</Tag>
        </Link>
      </>
    );
  } else state = 'Nothing deployed';
  return (
    <>
      <dt className="text-muted-foreground">{environmentWord(name)}</dt>
      <dd className="flex flex-wrap items-baseline gap-x-2">
        {state}
        {env ? (
          <Link href={`/environments/${env.id}`} className={LINK}>
            Environment details<span className="sr-only">: {environmentWord(name).toLowerCase()}</span>
          </Link>
        ) : null}
      </dd>
    </>
  );
}

/**
 * Where it is (Phase 6 ux §5.2): the status sentence (status, phase, verdict), the two environments, the seven-step
 * pipeline as words (never a progress bar), and the retry line after a step that ended the release.
 */
export function WhereItIs({
  release,
  environments,
  phaseContext,
  productionTag,
  manage,
}: {
  release: ReleaseDetail;
  environments: readonly EnvironmentSummary[];
  phaseContext: PhaseContext;
  productionTag: string | null;
  manage: boolean;
}) {
  const staging = environments.find((env) => env.name === 'staging');
  const production = environments.find((env) => env.name === 'production');
  const { steps, failedIndex } = releasePipeline(release, { freezeActive: phaseContext.freezeActive ?? false, nextWindow: phaseContext.nextWindow ?? null });
  const status = releaseStatusSentence({
    status: release.status,
    sha7: release.commitShort,
    fixRound: release.fixRound,
    maxFixRounds: release.policy?.maxFixRounds ?? null,
    finalTag: release.finalTag,
    inProduction: release.inProduction,
    releasedAt: release.releasedAt,
    productionTag,
    decidedBy: release.approval?.decidedBy?.name ?? null,
    decidedAt: release.approval?.decidedAt ?? null,
    formatDate: formatDateTime,
    targetBranch: release.repository.targetBranch,
  });
  const phase = release.phase && IN_FLIGHT_STATUSES.includes(release.status) ? phaseSentence(release.phase, { ...phaseContext, waitingFor: release.waitingFor }) : null;
  const verdict = release.status === 'verified' && release.verdict ? verdictClause(release.verdict, release.defectCounts.blockingOpen) : null;
  const ended = failedIndex !== null && failedIndex < 6 && !IN_FLIGHT_STATUSES.includes(release.status);
  const taskHref = `/projects/${release.project.id}#${taskAnchorId(release.taskId)}`;
  return (
    <section aria-labelledby={RELEASE_STATUS_HEADING_ID} className="grid gap-3">
      <h2 id={RELEASE_STATUS_HEADING_ID} tabIndex={-1} className="scroll-mt-20 text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
        Where it is
      </h2>
      <p className="max-w-prose text-sm">
        <span className="font-medium">{status}</span>
        {phase ? ` ${phase}` : ''}
        {verdict ? ` ${verdict}` : ''}
      </p>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <EnvironmentLine release={release} env={staging} name="staging" />
        <EnvironmentLine release={release} env={production} name="production" />
      </dl>
      <ol aria-label="Release pipeline" className="grid gap-1 text-sm">
        {steps.map((step) => (
          <li key={step.label}>
            {step.label} — <span className="font-medium">{step.state}</span>
          </li>
        ))}
      </ol>
      {ended ? (
        <p className="text-sm text-muted-foreground">
          An owner or admin can retry the release task on the project page.
          {manage ? (
            <>
              {' '}
              <Link href={taskHref} className={LINK}>
                Retry on the project page
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
      {release.fixRound > 0 || release.phase === 'fixing' ? (
        <p className="text-sm">
          Fix round {release.phase === 'fixing' ? release.fixRound + 1 : release.fixRound}:{' '}
          <Link href={taskHref} className={LINK}>
            See the fix tasks on the project page
          </Link>
        </p>
      ) : null}
    </section>
  );
}

const result = (value: string) => (value === 'passed' ? 'Passed' : value === 'failed' ? 'Failed' : 'Not run yet');

/** Staging verification (§5.5): before the switch (system facts), then the agents' reviews with the caveat. */
export function StagingVerification({
  release,
  docs,
  stagingTagBefore,
}: {
  release: ReleaseDetail;
  docs: Readonly<Record<string, ReleaseReviewDocument>>;
  stagingTagBefore: string | null;
}) {
  const staging = release.deployments.find((d) => d.environmentName === 'staging' && d.action === 'deploy' && d.release?.id === release.id);
  const smokeRun = [...release.checkRuns].filter((run) => run.step === 'smoke' && run.headSha === release.commitSha).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const v = release.verification;
  const switched = staging?.status === 'succeeded';
  const reviewsStarted = release.reviews.length > 0 || release.phase === 'reviewing';
  const policy = release.policy;
  const enabled = [policy?.securityReview !== false ? 'Security' : null, policy?.qaVerification !== false ? 'QA' : null].filter(Boolean);
  const running = release.phase === 'reviewing' ? `The ${enabled.join(' and ')} ${enabled.length === 1 ? 'review is' : 'reviews are'} running.` : null;
  const notBuilt = release.status === 'build_failed' || (release.status === 'building' && !staging);
  let smoke: string;
  if (v.smoke === 'passed') smoke = smokeRun?.summary ? `Passed: ${smokeRun.summary} (from the test runner’s report, not an agent)` : 'Passed (from the test runner’s report, not an agent)';
  else if (v.smoke === 'failed') smoke = smokeRun?.summary ? `Failed: ${smokeRun.summary} (from the test runner’s report, not an agent)` : 'Failed: the results couldn’t be read, so the exit code decided.';
  else if (v.smoke === 'skipped') smoke = 'Skipped: this repository’s project template has no smoke tests';
  else smoke = 'Not run yet';
  return (
    <section aria-labelledby={VERIFICATION_HEADING_ID} className="grid gap-3">
      <h2 id={VERIFICATION_HEADING_ID} tabIndex={-1} className="scroll-mt-20 text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
        Staging verification
      </h2>
      {notBuilt ? (
        <p className="text-sm">Not verified: the release didn’t get past {release.image.imageId ? 'the image build' : 'the release checks'}.</p>
      ) : (
        <>
          <p className="max-w-prose text-sm text-muted-foreground">
            Before staging switches to a new version, it must answer the health check, the platform checks and the smoke tests. Then the Security and QA agents review the release with
            read-only access to a clean copy of commit <code className="font-mono text-xs">{release.commitShort}</code>.
          </p>
          <h3 className="text-base font-semibold">Before the switch</h3>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
            <dt className="text-muted-foreground">Health check</dt>
            <dd>
              {result(v.health)} <span className="block text-xs text-muted-foreground">The gateway is up, the API’s /health answers, and the web page exists.</span>
            </dd>
            <dt className="text-muted-foreground">Platform checks</dt>
            <dd>
              {result(v.probes)}{' '}
              <span className="block text-xs text-muted-foreground">
                <code className="font-mono">GET /</code> returns the web page; <code className="font-mono">GET /api/health</code> returns{' '}
                <code className="font-mono">{'{"status":"ok"}'}</code>.
              </span>
            </dd>
            <dt className="text-muted-foreground">Smoke tests</dt>
            <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{smoke}</dd>
            <dt className="text-muted-foreground">Switched</dt>
            <dd>
              {switched && staging?.finishedAt ? (
                <>
                  Staging switched to this candidate <time dateTime={staging.finishedAt}>{formatDateTime(staging.finishedAt)}</time>.
                </>
              ) : staging && (staging.status === 'failed' || staging.status === 'rolled_back') ? (
                `Staging didn’t switch: it kept serving ${staging.fromRelease?.tag ?? stagingTagBefore ?? 'nothing'}.`
              ) : (
                'Not yet.'
              )}
            </dd>
          </dl>
          {staging?.hasLog && staging.status !== 'succeeded' ? (
            <a href={deploymentLogHref(staging.id, { releaseId: release.id })} className={`w-fit text-sm ${LINK}`}>
              Download the deployment log
            </a>
          ) : null}
          {reviewsStarted ? (
            <ReleaseReviews
              reviews={release.reviews}
              docs={docs}
              candidate={release.candidate}
              tag={release.tag}
              block={policy?.blockSeverity ?? null}
              defects={release.defects}
              running={running}
            />
          ) : (
            <p className="text-sm text-muted-foreground">Reviews start after staging switches to this candidate.</p>
          )}
        </>
      )}
    </section>
  );
}
