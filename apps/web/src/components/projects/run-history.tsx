import type { ProjectDetail, ProjectRun, ProjectTask } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { formatDateTime } from '@/lib/format';
import Link from 'next/link';
import { failureExplanation, failureLink, formatDuration, formatTokens, formatUsd, needsInputExplanation } from '@/lib/projects/format';
import { RunStatusBadge, TestTransportBadge } from './status-badges';

const NARROW_HIDDEN = 'hidden sm:table-cell';

/** Open by default when there is something to read: a failure, a budget stop, or more than one attempt. */
export function runsOpenByDefault(task: ProjectTask, runCount: number): boolean {
  return task.status === 'failed' || (task.status === 'blocked' && task.blockedReason === 'budget_exceeded') || runCount > 1;
}

/**
 * Every run of the task, attempt ascending, including failed and duplicate runs, so the costs reconcile. Only the
 * latest run's explanation says what happens next (an engineering failure's retry tail, Phase 4 ux §9.2).
 */
export function RunHistory({
  task,
  runs,
  manage = false,
  repository = null,
}: {
  task: ProjectTask;
  runs: readonly ProjectRun[];
  manage?: boolean;
  /** ADR 0020: failures name the target branch and GitHub owner, and link the next step (GitHub ux §1.7). */
  repository?: ProjectDetail['repository'];
}) {
  const ordered = [...runs].sort((a, b) => a.attempt - b.attempt || a.createdAt.localeCompare(b.createdAt));
  const latestId = ordered.at(-1)?.id;
  return (
    <details open={runsOpenByDefault(task, runs.length)} className="rounded-md border border-border px-3">
      <summary className="cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        Runs ({runs.length})
      </summary>
      <div className="pb-3">
        <Table containerLabel={`Runs for ${task.title}`}>
          <caption className="sr-only">Runs for {task.title}</caption>
          <TableHeader>
            <TableRow>
              <TableHead>Attempt</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className={NARROW_HIDDEN}>Started</TableHead>
              <TableHead className={NARROW_HIDDEN}>Duration</TableHead>
              <TableHead>Tokens</TableHead>
              <TableHead className="text-right">Cost</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ordered.map((run) => {
              const duration = formatDuration(run);
              const failureContext = {
                role: task.assigneeRole,
                latest: run.id === latestId,
                taskStatus: task.status,
                blockedReason: task.blockedReason,
                attempts: task.attempts,
                maxAttempts: task.maxAttempts,
                manage,
                repository,
              };
              const explanation = failureExplanation(run, failureContext) ?? (run.status === 'needs_input' ? needsInputExplanation() : null);
              const nextStep = failureLink(run, failureContext);
              const otherAgent = task.assignee !== null && run.agent.id !== task.assignee.id;
              const explanationId = `run-${run.id}-why`;
              return [
                <TableRow key={run.id} className={explanation ? 'border-b-0' : undefined}>
                  <TableRowHeader className="whitespace-nowrap" aria-describedby={explanation ? explanationId : undefined}>
                    Attempt {run.attempt}
                    {otherAgent ? ` · ${run.agent.name}` : null}
                    {/* The Started column is hidden on phones, so the start time moves under the attempt there. */}
                    {run.startedAt ? (
                      <time dateTime={run.startedAt} className="block text-xs text-muted-foreground sm:hidden">
                        {formatDateTime(run.startedAt)}
                      </time>
                    ) : null}
                    {run.reviewRunCount > 0 ? (
                      <span className="block text-xs text-muted-foreground tabular-nums">
                        Includes {run.reviewRunCount} review {run.reviewRunCount === 1 ? 'run' : 'runs'} ({formatUsd(run.reviewCostUsd)})
                      </span>
                    ) : null}
                  </TableRowHeader>
                  <TableCell>
                    <RunStatusBadge status={run.status} />
                  </TableCell>
                  <TableCell className={`${NARROW_HIDDEN} whitespace-nowrap text-muted-foreground`}>
                    {run.startedAt ? <time dateTime={run.startedAt}>{formatDateTime(run.startedAt)}</time> : '—'}
                  </TableCell>
                  <TableCell className={`${NARROW_HIDDEN} whitespace-nowrap tabular-nums`}>
                    {duration ?? (
                      <>
                        <span aria-hidden="true">—</span>
                        <span className="sr-only">not recorded</span>
                      </>
                    )}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {formatTokens(run.inputTokens)} in / {formatTokens(run.outputTokens)} out
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                      <span>{formatUsd(run.costUsd)}</span>
                      {run.transport === 'fake' ? <TestTransportBadge /> : null}
                    </span>
                  </TableCell>
                </TableRow>,
                explanation ? (
                  <TableRow key={`${run.id}-why`}>
                    <TableCell id={explanationId} colSpan={6} className="pt-0 text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
                      {explanation}
                      {nextStep ? (
                        <>
                          {' '}
                          <Link href={nextStep.href} className="inline-block py-0.5 underline underline-offset-4">
                            {nextStep.label}
                          </Link>
                        </>
                      ) : null}
                      {run.status === 'needs_input' ? (
                        <>
                          {' '}
                          <Link
                            href={run.qualityGateApprovalId ? `/approvals#approval-${run.qualityGateApprovalId}` : '/approvals'}
                            className="inline-block py-0.5 underline underline-offset-4"
                          >
                            {manage ? 'Review the decision' : 'View the decision'}
                          </Link>
                        </>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ) : null,
              ];
            })}
          </TableBody>
        </Table>
      </div>
    </details>
  );
}
