import { type CheckRun, type CheckStep, PHASE4_CHECK_STEPS, PULL_REQUEST_CHECK_STEPS } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { checkExplanation, checkGroupQualifier, checkStatusBadge, type CheckGroup, formatBytes, formatStepDuration, groupChecksByHead, notRunLine, runningLine, shortSha, stepLabel } from '@/lib/repositories/format';
import { checkLogHref } from '@/lib/repositories/log-proxy';
import { CheckStatusBadge, Sha } from './parts';

const WIDE = 'hidden sm:table-cell';
const SUMMARY_ROW = 'cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

/**
 * "Download log" (§5.4.1): a plain link to the same-origin route. Its name starts with the visible text (SC 2.5.3), then
 * names the step, result and commit. The log is never rendered inline.
 */
export function DownloadLog({ run, pullRequestId }: { run: CheckRun; pullRequestId: string }) {
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1">
      <a
        href={checkLogHref(run.id, pullRequestId)}
        aria-label={`Download log: ${stepLabel(run.step)}, ${checkStatusBadge(run.status).label.toLowerCase()}, commit ${shortSha(run.headSha)}`}
        className="inline-block py-1 underline underline-offset-4"
      >
        Download log
      </a>
      <span className="text-xs text-muted-foreground tabular-nums">({formatBytes(run.logSizeBytes)})</span>
    </span>
  );
}

function GroupTable({ group, pullRequestId }: { group: CheckGroup; pullRequestId: string }) {
  return (
    <Table containerLabel={`Checks on commit ${shortSha(group.headSha)}`}>
      <TableHeader>
        <TableRow>
          <TableHead>Step</TableHead>
          <TableHead className={WIDE}>Result</TableHead>
          <TableHead className={WIDE}>Duration</TableHead>
          <TableHead className={WIDE}>Exit code</TableHead>
          <TableHead>Log</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {group.runs.map((run) => (
          <TableRow key={run.id}>
            <TableRowHeader className="align-top">
              {stepLabel(run.step)}
              <span className="flex flex-wrap items-center gap-1.5 pt-1 text-xs text-muted-foreground tabular-nums sm:hidden">
                <CheckStatusBadge status={run.status} />
                <span>{formatStepDuration(run.durationMs)}</span>
              </span>
            </TableRowHeader>
            <TableCell className={`${WIDE} align-top`}>
              <CheckStatusBadge status={run.status} />
            </TableCell>
            <TableCell className={`${WIDE} align-top whitespace-nowrap tabular-nums`}>{formatStepDuration(run.durationMs)}</TableCell>
            <TableCell className={`${WIDE} align-top tabular-nums`}>
              {run.exitCode === null ? (
                <>
                  <span aria-hidden="true">—</span>
                  <span className="sr-only">none</span>
                </>
              ) : (
                run.exitCode
              )}
            </TableCell>
            <TableCell className="align-top">
              <DownloadLog run={run} pullRequestId={pullRequestId} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function GroupNotes({ group, running, steps }: { group: CheckGroup; running: boolean; steps: readonly CheckStep[] }) {
  const failures = group.runs.filter((run) => run.status !== 'passed' && run.status !== 'skipped');
  const notRun = notRunLine(group.runs, steps);
  const next = runningLine(group.runs, running, steps);
  if (failures.length === 0 && !notRun && !next) return null;
  return (
    <div className="grid gap-1 text-sm text-muted-foreground">
      {failures.map((run) => {
        const explanation = checkExplanation(run);
        return (
          <p key={run.id} className="max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]">
            <span className="font-medium text-foreground">{stepLabel(run.step)}:</span> {explanation}
            {run.summary ? ` Details: ${run.summary}` : null}
          </p>
        );
      })}
      {notRun ? <p>{notRun}</p> : null}
      {next ? <p>{next}</p> : null}
    </div>
  );
}

function Group({
  group,
  pullRequestId,
  newest,
  prStatus,
  running,
  steps = PHASE4_CHECK_STEPS,
  round,
  baseBranch,
}: {
  group: CheckGroup;
  pullRequestId: string;
  newest: boolean;
  prStatus: string;
  running: boolean;
  steps?: readonly CheckStep[];
  round?: number;
  baseBranch?: string | null | undefined;
}) {
  const qualifier = checkGroupQualifier({ trigger: group.trigger, newest, prStatus, baseBranch, ...(round !== undefined ? { round } : {}) });
  const headingId = `checks-${group.headSha}`;
  return (
    <section aria-labelledby={headingId} className="grid min-w-0 gap-2">
      <h3 id={headingId} className="text-base font-semibold">
        Checks on <Sha sha={group.headSha} />
        {qualifier ? (
          <>
            {' '}
            <span className="font-normal text-muted-foreground">{qualifier}</span>
          </>
        ) : null}
      </h3>
      {/* The full SHA for readers who compare commits, outside the heading so headings stay short (§0.2). */}
      <p className="sr-only">Full commit SHA: {group.headSha}</p>
      <GroupTable group={group} pullRequestId={pullRequestId} />
      <GroupNotes group={group} running={running} steps={steps} />
    </section>
  );
}

/**
 * Check history (Phase 5 ux §3.5): every check run grouped by commit, all groups in one closed disclosure, because the
 * quality gate above already shows the results that count (U-1). Lint, audit and secret-scan rows appear in gate order.
 */
export function CheckHistorySection({
  checkRuns,
  pullRequestId,
  prStatus,
  roundsByHead,
  baseBranch,
}: {
  checkRuns: readonly CheckRun[];
  pullRequestId: string;
  prStatus: string;
  roundsByHead: ReadonlyMap<string, number>;
  /** The branch the pull request targets ("after updating with {base}", GitHub ux §13). */
  baseBranch?: string | null;
}) {
  const groups = groupChecksByHead(checkRuns);
  const truncated = checkRuns.some((run) => run.logTruncated);
  return (
    <section aria-labelledby="check-history-heading" className="grid min-w-0 gap-3">
      <h2 id="check-history-heading" className="text-lg font-semibold">
        Check history
      </h2>
      <p className="text-sm text-muted-foreground">Every check run on this pull request, grouped by commit. The quality gate above shows the results that count.</p>
      {truncated ? <p className="text-sm text-muted-foreground">Logs over 256 KB keep their first and last parts; the file marks where text was removed.</p> : null}
      {groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">No checks have run on this pull request yet.</p>
      ) : (
        <details className="rounded-md border border-border px-3">
          <summary className={SUMMARY_ROW}>
            Check runs by commit ({groups.length} {groups.length === 1 ? 'commit' : 'commits'})
          </summary>
          <div className="grid gap-6 pb-3">
            {groups.map((group, index) => (
              <Group
                key={group.headSha}
                group={group}
                pullRequestId={pullRequestId}
                newest={index === 0}
                prStatus={prStatus}
                running={false}
                steps={PULL_REQUEST_CHECK_STEPS}
                round={roundsByHead.get(group.headSha)}
                baseBranch={baseBranch}
              />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

/**
 * Checks grouped by head commit, newest open (Phase 4 ux §5.4); older groups sit in one closed disclosure. Keys are
 * CheckRun ids and head SHAs, so a live refresh keeps focus on a "Download log" link and keeps the disclosure open.
 */
export function ChecksSection({
  checkRuns,
  pullRequestId,
  prStatus,
  running,
  baseBranch,
}: {
  checkRuns: readonly CheckRun[];
  pullRequestId: string;
  prStatus: string;
  running: boolean;
  baseBranch?: string | null;
}) {
  const groups = groupChecksByHead(checkRuns);
  const [newest, ...earlier] = groups;
  const truncated = checkRuns.some((run) => run.logTruncated);
  return (
    <section aria-labelledby="checks-heading" className="grid min-w-0 gap-3">
      <h2 id="checks-heading" className="text-lg font-semibold">
        Checks
      </h2>
      <p className="text-sm text-muted-foreground">
        Each step runs in an isolated container. Install can reach the package registry; build and test have no network access.
      </p>
      {truncated ? <p className="text-sm text-muted-foreground">Logs over 256 KB keep their first and last parts; the file marks where text was removed.</p> : null}
      {newest ? (
        <Group group={newest} pullRequestId={pullRequestId} newest prStatus={prStatus} running={running} baseBranch={baseBranch} />
      ) : (
        <p className="text-sm text-muted-foreground">{running ? 'Checks are starting.' : 'No checks have run on this pull request yet.'}</p>
      )}
      {earlier.length > 0 ? (
        <details className="rounded-md border border-border px-3">
          <summary className={SUMMARY_ROW}>
            Earlier checks ({earlier.length} {earlier.length === 1 ? 'commit' : 'commits'})
          </summary>
          <div className="grid gap-6 pb-3">
            {earlier.map((group) => (
              <Group key={group.headSha} group={group} pullRequestId={pullRequestId} newest={false} prStatus={prStatus} running={false} baseBranch={baseBranch} />
            ))}
          </div>
        </details>
      ) : null}
    </section>
  );
}
