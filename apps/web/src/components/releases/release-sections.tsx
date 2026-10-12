import Link from 'next/link';
import { type CheckRun, RELEASE_CHECK_STEPS, type ReleaseDetail } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { BlockingWord, DefectStatusBadge, Dot, Location, SeverityBadge } from '@/components/quality/parts';
import { CheckStatusBadge, Sha } from '@/components/repositories/parts';
import { TestTransportBadge } from '@/components/projects/status-badges';
import { formatDateTime } from '@/lib/format';
import { deploymentActionWord, deploymentByWord, deploymentPhaseWord, deploymentStatusWord, environmentWord, isReleaseStop } from '@/lib/environments/format';
import { AGENT_ROLE_LABELS } from '@aico/shared';
import { formatTokens, formatUsd, taskAnchorId } from '@/lib/projects/format';
import { blockScope, defectSourceWord, defectStatusBadge, severityBadge } from '@/lib/quality/format';
import { orderPullRequestDefects, pullRequestCountsLine, totalCount } from '@/lib/quality/defects';
import { deploymentLogHref, releaseReportHref } from '@/lib/releases/download-proxy';
import { formatImageSize, versionRule } from '@/lib/releases/format';
import { checkStatusBadge, formatBytes, formatStepDuration, stepLabel } from '@/lib/repositories/format';
import { releaseCheckLogHref } from '@/lib/repositories/log-proxy';
import { DeploymentStatusBadge, ImageId, LINK, MONO, None, Tag } from './parts';

const TABLET = 'hidden sm:table-cell';
const DESKTOP = 'hidden lg:table-cell';
const SUMMARY_ROW = 'cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';
export const RELEASE_DEFECTS_LIMIT = 50;
const CHANGELOG_VISIBLE = 20;

function Section({ id, title, children, headingId }: { id?: string; headingId?: string; title: string; children: React.ReactNode }) {
  const hid = headingId ?? `${id ?? title.toLowerCase().replace(/[^a-z]+/g, '-')}-heading`;
  return (
    <section aria-labelledby={hid} className="grid min-w-0 gap-3">
      <h2 id={hid} tabIndex={-1} className="scroll-mt-20 text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
        {title}
      </h2>
      {children}
    </section>
  );
}

const latestRuns = (release: ReleaseDetail): Map<string, CheckRun> => {
  const map = new Map<string, CheckRun>();
  for (const run of [...release.checkRuns].filter((r) => r.headSha === release.commitSha).sort((a, b) => a.createdAt.localeCompare(b.createdAt))) map.set(run.step, run);
  return map;
};

/** Changelog (§5.3): written by the system from git; the first 20 rows, the rest in a closed disclosure; commits the cut didn't read (V-33) last. */
export function Changelog({ release, baseTag }: { release: ReleaseDetail; baseTag: { id: string; tag: string } | null }) {
  const { entries, totalCount: total, omittedEarlierCommits: omitted } = release.changelog;
  const caption = `Changelog of ${release.tag}`;
  const table = (rows: typeof entries, label: string) => (
    <Table containerLabel={label}>
      <TableHeader>
        <TableRow>
          <TableHead>Task</TableHead>
          <TableHead className={DESKTOP}>Key</TableHead>
          <TableHead className={TABLET}>Role</TableHead>
          <TableHead className={TABLET}>Pull request</TableHead>
          <TableHead className={DESKTOP}>Commit</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((entry) => (
          <TableRow key={entry.commitSha}>
            <TableRowHeader className="align-top">
              <Link href={`/projects/${release.project.id}#${taskAnchorId(entry.taskId)}`} className={`${LINK} whitespace-pre-wrap`}>
                “{entry.title}”
              </Link>
              <span className="block text-xs text-muted-foreground lg:hidden">
                {entry.taskKey ? <code className={MONO}>{entry.taskKey}</code> : null}
                <span className="sm:hidden">
                  {entry.taskKey ? ' · ' : ''}
                  {AGENT_ROLE_LABELS[entry.role]}
                </span>
              </span>
              {entry.pullRequestNumber ? (
                <span className="block text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere] sm:hidden">
                  PR #{entry.pullRequestNumber}: {entry.pullRequestTitle ?? ''}
                </span>
              ) : null}
            </TableRowHeader>
            <TableCell className={`${DESKTOP} align-top`}>{entry.taskKey ? <code className={MONO}>{entry.taskKey}</code> : <None />}</TableCell>
            <TableCell className={`${TABLET} align-top`}>{AGENT_ROLE_LABELS[entry.role]}</TableCell>
            <TableCell className={`${TABLET} align-top whitespace-pre-wrap [overflow-wrap:anywhere]`}>
              {entry.pullRequestNumber ? `#${entry.pullRequestNumber} ${entry.pullRequestTitle ?? ''}` : <None />}
            </TableCell>
            <TableCell className={`${DESKTOP} align-top`}>
              <Sha sha={entry.commitSha} prefix={false} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
  const first = entries.slice(0, CHANGELOG_VISIBLE);
  const rest = entries.slice(CHANGELOG_VISIBLE);
  return (
    <Section id="changelog" title={`Changelog (${total})`}>
      <p className="max-w-prose text-sm text-muted-foreground">
        Built from the merge commits on <code className="font-mono text-xs [overflow-wrap:anywhere]">{release.repository.targetBranch}</code> since{' '}
        {baseTag ? (
          <Link href={`/releases/${baseTag.id}`} className={LINK}>
            {baseTag.tag}
          </Link>
        ) : (
          'the start of the project'
        )}
        : each line is a task whose pull request merged. Written by the system from git, not by an agent.
      </p>
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">No merges since the previous release.</p>
      ) : (
        <>
          {table(first, caption)}
          {rest.length > 0 ? (
            <details className="rounded-md border border-border px-3">
              <summary className={SUMMARY_ROW}>Show all {entries.length} entries</summary>
              <div className="pb-3">{table(rest, `${caption} (continued)`)}</div>
            </details>
          ) : null}
          {total > entries.length ? <p className="text-sm text-muted-foreground">{total - entries.length} more merges aren’t listed: a changelog keeps the first 200.</p> : null}
        </>
      )}
      {omitted !== undefined ? (
        <p className="text-sm text-muted-foreground">
          and {formatTokens(omitted)} earlier {omitted === 1 ? 'commit' : 'commits'} (not read)
        </p>
      ) : null}
    </Section>
  );
}

/** Release checks (§5.4): seven fixed rows, always present; logs through the same-origin proxy without a pull request. */
export function ReleaseChecks({ release, templateSkipsSmoke }: { release: ReleaseDetail; templateSkipsSmoke: boolean }) {
  const runs = latestRuns(release);
  const inFlight = release.status === 'building' || release.status === 'verifying';
  const stopped = RELEASE_CHECK_STEPS.map((step) => runs.get(step)).find((run) => run && (run.status === 'failed' || run.status === 'timed_out' || run.status === 'error'));
  const missing = stopped ? RELEASE_CHECK_STEPS.filter((step) => !runs.has(step)) : [];
  const audit = runs.get('audit');
  return (
    <Section id="checks" title="Release checks">
      <p className="max-w-prose text-sm text-muted-foreground">
        Run again on the release commit, because pull requests that each passed can break <code className="font-mono text-xs [overflow-wrap:anywhere]">{release.repository.targetBranch}</code> together. Install, build, lint and test run in isolated containers without network.
      </p>
      <Table containerLabel={`Release checks of ${release.tag}`}>
        <TableHeader>
          <TableRow>
            <TableHead>Step</TableHead>
            <TableHead className={TABLET}>Result</TableHead>
            <TableHead className={TABLET}>Duration</TableHead>
            <TableHead>Details</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {RELEASE_CHECK_STEPS.map((step) => {
            const run = runs.get(step);
            const notYet = inFlight && !stopped ? 'Not run yet' : 'Didn’t run';
            return (
              <TableRow key={run?.id ?? step}>
                <TableRowHeader className="align-top">
                  {stepLabel(step)}
                  <span className="block text-xs text-muted-foreground tabular-nums sm:hidden">
                    {run ? `${checkStatusBadge(run.status).label} · ${formatStepDuration(run.durationMs)}` : notYet}
                  </span>
                </TableRowHeader>
                <TableCell className={`${TABLET} align-top`}>
                  {run ? <CheckStatusBadge status={run.status} /> : <span className="text-muted-foreground">{notYet}</span>}
                  {run?.status === 'skipped' && step === 'smoke' && templateSkipsSmoke ? (
                    <span className="block max-w-prose pt-1 text-xs text-muted-foreground">This repository uses an older project template, which has no smoke tests. Health and platform checks still ran.</span>
                  ) : null}
                </TableCell>
                <TableCell className={`${TABLET} align-top whitespace-nowrap tabular-nums`}>{run ? formatStepDuration(run.durationMs) : <None />}</TableCell>
                <TableCell className="align-top">
                  {run && run.logSizeBytes > 0 ? (
                    <span className="inline-flex flex-wrap items-baseline gap-x-1">
                      <a href={releaseCheckLogHref(run.id, release.id)} className={LINK}>
                        Download log<span className="sr-only">: {stepLabel(step)}, {checkStatusBadge(run.status).label.toLowerCase()}, {release.tag}</span>
                      </a>
                      <span className="text-xs text-muted-foreground tabular-nums">({formatBytes(run.logSizeBytes)})</span>
                    </span>
                  ) : (
                    <None />
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {stopped && missing.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          {missing.map((step) => stepLabel(step)).join(', ')} didn’t run because {stepLabel(stopped.step).toLowerCase()} {stopped.status === 'error' ? 'couldn’t run' : 'failed'}.
        </p>
      ) : null}
      {stopped?.summary ? <p className="max-w-prose whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]">Details: {stopped.summary}</p> : null}
      {audit && audit.status === 'passed' && audit.summary && /advisor/i.test(audit.summary) && release.policy ? (
        <p className="max-w-prose text-sm text-muted-foreground">
          {audit.summary} They don’t stop the release; they count as risk for the production decision (blocking at {blockScope(release.policy.blockSeverity)}).
        </p>
      ) : null}
    </Section>
  );
}

/** Release defects (§5.6): the API's counts, at most 50 rows, open blocking first. */
export function ReleaseDefects({ release }: { release: ReleaseDetail }) {
  const total = totalCount(release.defectCounts.byStatus);
  const line = pullRequestCountsLine(release.defectCounts.byStatus, release.defectCounts.blockingOpen);
  const rows = orderPullRequestDefects(release.defects).slice(0, RELEASE_DEFECTS_LIMIT);
  const inFlight = release.status === 'building' || release.status === 'verifying';
  return (
    <Section id="release-defects" title={`Release defects (${total})`}>
      {total === 0 || !line ? (
        <p className="text-sm text-muted-foreground">
          {inFlight ? 'No defects yet. Defects are recorded when smoke tests fail or reviews find blocking problems.' : 'No release defects: the smoke tests and reviews found nothing to record.'}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground tabular-nums">{line}</p>
          <Table containerLabel={`Defects of ${release.tag}`}>
            <TableHeader>
              <TableRow>
                <TableHead>Defect</TableHead>
                <TableHead className={TABLET}>Severity</TableHead>
                <TableHead className={TABLET}>Status</TableHead>
                <TableHead className={TABLET}>Source</TableHead>
                <TableHead className={DESKTOP}>Location</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((defect) => (
                <TableRow key={defect.id}>
                  <TableRowHeader className="align-top">
                    <Link href={`/defects/${defect.id}`} className={`${LINK} whitespace-pre-wrap`}>
                      {defect.title}
                    </Link>
                    <span className="block text-xs text-muted-foreground sm:hidden">
                      {severityBadge(defect.severity).label} · {defectStatusBadge(defect.status).label}
                      {defect.status === 'open' && defect.blocking ? ', blocking' : ''} · {defectSourceWord(defect.source)}
                    </span>
                  </TableRowHeader>
                  <TableCell className={`${TABLET} align-top`}>
                    <SeverityBadge severity={defect.severity} />
                  </TableCell>
                  <TableCell className={`${TABLET} align-top`}>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <DefectStatusBadge status={defect.status} />
                      {defect.status === 'open' ? (
                        <>
                          <Dot />
                          <BlockingWord blocking={defect.blocking} />
                        </>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell className={`${TABLET} align-top`}>{defectSourceWord(defect.source)}</TableCell>
                  <TableCell className={`${DESKTOP} align-top`}>{defect.path ? <Location path={defect.path} line={defect.line} /> : <None />}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {total > rows.length ? (
            <Link href={`/defects?releaseId=${release.id}`} className={`w-fit text-sm ${LINK}`}>
              View all {total} defects of this release
            </Link>
          ) : null}
          {release.candidate > 1 ? (
            <p className="max-w-prose text-sm text-muted-foreground">Open defects from earlier candidates of this release are listed with this one until a later review reports them fixed.</p>
          ) : null}
        </>
      )}
    </Section>
  );
}

/** Report (§5.7): one line per version with JSON and Markdown downloads through the same-origin proxy. */
export function ReleaseReport({ release, viewer }: { release: ReleaseDetail; viewer: boolean }) {
  const reports = [...release.reports].sort((a, b) => b.version - a.version);
  return (
    <Section headingId="report-heading" title="Report">
      <p className="max-w-prose text-sm text-muted-foreground">
        A record of this release: requirements traced to tasks, pull requests, quality results, verification, approvals, deployments, cost and time. Written by the system; it
        never leaves this app.{viewer ? ' Decision reasons are hidden in your copy.' : ''}
      </p>
      {reports.length === 0 ? (
        <p className="text-sm text-muted-foreground">The report is written when production approval is asked and again when the release ends.</p>
      ) : (
        <ul className="grid gap-2 text-sm">
          {reports.map((report) => (
            <li key={report.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                Version {report.version} · {report.stage === 'final' ? 'Final' : 'Verification stage (written when production approval was asked)'} ·{' '}
                <time dateTime={report.createdAt}>{formatDateTime(report.createdAt)}</time>
              </span>
              <a href={releaseReportHref(release.id, 'json', report.version)} className={LINK}>
                Download JSON<span className="sr-only">: report version {report.version} of {release.tag}</span>
              </a>
              <a href={releaseReportHref(release.id, 'md', report.version)} className={LINK}>
                Download Markdown<span className="sr-only">: report version {report.version} of {release.tag}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** Image (§5.8). */
export function ReleaseImage({ release }: { release: ReleaseDetail }) {
  const { image } = release;
  const built = image.imageId !== null;
  return (
    <Section id="image" title="Image">
      {!built ? (
        <p className="text-sm text-muted-foreground">
          {release.status === 'build_failed' || release.status === 'building' ? 'No image: the release didn’t get past the release checks.' : 'Image details aren’t available.'}
        </p>
      ) : (
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="text-muted-foreground">Image</dt>
          <dd>
            <ImageId imageId={image.imageId ?? ''} />
          </dd>
          <dt className="text-muted-foreground">Size</dt>
          <dd className="tabular-nums">
            {image.removedAt ? (
              <>
                Removed <time dateTime={image.removedAt}>{formatDateTime(image.removedAt)}</time> to save space. This release can’t be deployed again; environments that served it
                before kept running until they changed.
              </>
            ) : image.sizeBytes !== null ? (
              formatImageSize(image.sizeBytes)
            ) : (
              <None label="not recorded" />
            )}
          </dd>
          <dt className="text-muted-foreground">Name</dt>
          <dd>{image.imageRef ? <code className={MONO}>{image.imageRef}</code> : <None />}</dd>
          <dt className="text-muted-foreground">File list</dt>
          <dd>{image.hasManifest ? 'Recorded' : 'Not recorded'}</dd>
          <dt className="text-muted-foreground">Base</dt>
          <dd className="text-muted-foreground">Built from the sandbox image pinned by digest, with copy steps only: no command from the repository ran.</dd>
        </dl>
      )}
    </Section>
  );
}

/** Deployments of this release (§5.9): reasons for Owner and Admin only (V-7). */
export function ReleaseDeployments({ release, viewer }: { release: ReleaseDetail; viewer: boolean }) {
  const rows = [...release.deployments].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <Section id="deployments" title={`Deployments (${rows.length})`}>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Not deployed yet.</p>
      ) : (
        <Table containerLabel={`Deployments of ${release.tag}`}>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead className={TABLET}>Environment</TableHead>
              <TableHead className={TABLET}>Action</TableHead>
              <TableHead className={DESKTOP}>By</TableHead>
              <TableHead className={TABLET}>Status</TableHead>
              <TableHead className={DESKTOP}>Duration</TableHead>
              <TableHead className={TABLET}>Log</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((deployment) => {
              const at = deployment.startedAt ?? deployment.createdAt;
              const by = deploymentByWord({ trigger: deployment.trigger, requestedBy: deployment.requestedBy });
              const log = deployment.hasLog ? (
                <a href={deploymentLogHref(deployment.id, { releaseId: release.id })} className={LINK}>
                  Download log
                  <span className="sr-only">
                    : {deploymentActionWord(deployment.action).toLowerCase()} on {environmentWord(deployment.environmentName).toLowerCase()}, {deploymentStatusWord(deployment.status)}
                  </span>
                </a>
              ) : (
                <None />
              );
              return (
                <TableRow key={deployment.id}>
                  <TableRowHeader className="align-top">
                    <time dateTime={at}>{formatDateTime(at)}</time>
                    <span className="block text-xs text-muted-foreground sm:hidden">
                      {environmentWord(deployment.environmentName)} · {deploymentActionWord(deployment.action)} · {deploymentStatusWord(deployment.status, { notBefore: deployment.notBefore })}
                    </span>
                    <span className="block sm:hidden">{deployment.hasLog ? log : null}</span>
                    {isReleaseStop(deployment.environmentName, deployment) ? (
                      <span className="block text-xs text-muted-foreground">Stopped after {release.finalTag ?? release.tag} reached production, to free a slot.</span>
                    ) : null}
                    {!viewer && deployment.reason ? (
                      <span className="block max-w-prose text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">Reason: “{deployment.reason}”</span>
                    ) : null}
                  </TableRowHeader>
                  <TableCell className={`${TABLET} align-top`}>
                    <Link href={`/environments/${deployment.environmentId}`} className={LINK}>
                      {environmentWord(deployment.environmentName)}
                    </Link>
                  </TableCell>
                  <TableCell className={`${TABLET} align-top`}>{deploymentActionWord(deployment.action)}</TableCell>
                  <TableCell className={`${DESKTOP} align-top`}>
                    {by.text}
                    {by.sr ? <span className="sr-only">{by.sr}</span> : null}
                  </TableCell>
                  <TableCell className={`${TABLET} align-top`}>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <DeploymentStatusBadge status={deployment.status} notBefore={deployment.notBefore} />
                      {deployment.status === 'running' && deployment.phase ? <span className="text-xs">{deploymentPhaseWord(deployment.phase)}</span> : null}
                    </span>
                  </TableCell>
                  <TableCell className={`${DESKTOP} align-top whitespace-nowrap tabular-nums`}>{deployment.durationMs !== null ? formatStepDuration(deployment.durationMs) : <None />}</TableCell>
                  <TableCell className={`${TABLET} align-top`}>{log}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}

const APPROVAL_MODE: Record<string, string> = { always: 'Always', risk_accepted: 'When risk was accepted', never: 'Only with open blocking defects' };
const onOff = (on: boolean) => (on ? 'On' : 'Off');

/** About this release (§5.11). */
export function AboutRelease({ release, previous, testTransport }: { release: ReleaseDetail; previous: { id: string; tag: string } | null; testTransport: boolean }) {
  const policy = release.policy;
  const max = policy?.maxFixRounds ?? null;
  return (
    <Section id="about" title="About this release">
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Release task</dt>
        <dd>
          <Link href={`/projects/${release.project.id}#${taskAnchorId(release.taskId)}`} className={LINK}>
            Release the project
          </Link>
        </dd>
        <dt className="text-muted-foreground">Version rule</dt>
        <dd>{versionRule(release.version)}</dd>
        <dt className="text-muted-foreground">Fix rounds used</dt>
        <dd className="tabular-nums">{max !== null ? `${release.fixRound} of ${max}` : release.fixRound}</dd>
        <dt className="text-muted-foreground">Release policy (when cut)</dt>
        <dd>
          {policy ? (
            <>
              Production approval: {APPROVAL_MODE[policy.productionApproval] ?? policy.productionApproval} · Approver: {policy.approverRole === 'OWNER' ? 'Owners only' : 'Owners and admins'} ·
              Separation of duties: {onOff(policy.separationOfDuties)} · Security review: {onOff(policy.securityReview)} · QA verification: {onOff(policy.qaVerification)} · Blocks at{' '}
              {blockScope(policy.blockSeverity)}
            </>
          ) : (
            'Not recorded.'
          )}{' '}
          <Link href="/settings/release" className={LINK}>
            Current policy
          </Link>
        </dd>
        <dt className="text-muted-foreground">Review API-equivalent cost</dt>
        <dd className="flex flex-wrap items-center gap-2 tabular-nums">
          {release.reviews.length === 0 ? 'None yet' : formatUsd(release.cost.reviewUsd)}
          {testTransport && release.reviews.length > 0 ? <TestTransportBadge /> : null}
        </dd>
        <dt className="text-muted-foreground">Previous release</dt>
        <dd>
          {previous ? (
            <Link href={`/releases/${previous.id}`} className={LINK}>
              <Tag>{previous.tag}</Tag>
            </Link>
          ) : (
            'None (first release)'
          )}
        </dd>
      </dl>
    </Section>
  );
}

export { Section };
