import type { ProjectRun, ProjectTask } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { formatDateTime } from '@/lib/format';
import { failureExplanation, formatDuration, formatTokens, formatUsd } from '@/lib/projects/format';
import { RunStatusBadge, TestTransportBadge } from './status-badges';

const NARROW_HIDDEN = 'hidden sm:table-cell';

/** Open by default when there is something to read: a failure, a budget stop, or more than one attempt. */
export function runsOpenByDefault(task: ProjectTask, runCount: number): boolean {
  return task.status === 'failed' || (task.status === 'blocked' && task.blockedReason === 'budget_exceeded') || runCount > 1;
}

/** Every run of the task, attempt ascending, including failed and duplicate runs, so the costs reconcile. */
export function RunHistory({ task, runs }: { task: ProjectTask; runs: readonly ProjectRun[] }) {
  const ordered = [...runs].sort((a, b) => a.attempt - b.attempt || a.createdAt.localeCompare(b.createdAt));
  return (
    <details open={runsOpenByDefault(task, runs.length)} className="rounded-md border border-border px-3">
      <summary className="cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        Runs ({runs.length})
      </summary>
      <div className="pb-3">
        <Table containerLabel={`Runs for ${task.title}`}>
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
              const explanation = failureExplanation(run);
              const otherAgent = task.assignee !== null && run.agent.id !== task.assignee.id;
              return [
                <TableRow key={run.id} className={explanation ? 'border-b-0' : undefined}>
                  <TableRowHeader className="whitespace-nowrap">
                    Attempt {run.attempt}
                    {otherAgent ? ` · ${run.agent.name}` : null}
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
                    <TableCell colSpan={6} className="pt-0 text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
                      {explanation}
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
