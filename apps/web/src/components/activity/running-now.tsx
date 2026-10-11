'use client';

import { isReleaseRun } from '@/lib/runs/release';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { ActivityRun } from '@aico/shared';
import { Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { formatDateTime } from '@/lib/format';
import { taskAnchorId } from '@/lib/projects/format';
import { roundWord } from '@/lib/quality/format';
import { formatElapsed } from '@/lib/runs/format';

export const ELAPSED_TICK_MS = 30_000;
const LINK = 'inline-block py-0.5 underline underline-offset-4 [overflow-wrap:anywhere]';

/**
 * Runs in progress. Elapsed time is computed in the browser from `startedAt` in whole minutes, re-rendered every 30 s;
 * it is not a live region and never announced (REQ-33). `renderedAt` keeps the server and first client render equal.
 */
export function RunningNow({ runs, renderedAt }: { runs: ActivityRun[]; renderedAt: string }) {
  const [now, setNow] = useState(() => Date.parse(renderedAt));
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS);
    return () => clearInterval(timer);
  }, [renderedAt]);
  if (runs.length === 0) return <p className="text-sm text-muted-foreground">No agent is running right now.</p>;
  return (
    <Table containerLabel="Runs in progress">
      <TableHeader>
        <TableRow>
          <TableHead>Agent</TableHead>
          <TableHead>Task</TableHead>
          <TableHead className="hidden sm:table-cell">Attempt</TableHead>
          <TableHead>Elapsed</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((run) => (
          <TableRow key={run.id}>
            <TableRowHeader>
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <Link href={`/organization/agents/${run.agent.id}`} className={LINK}>
                  {run.agent.name}
                </Link>
                {run.agent.archived ? <Badge variant="neutral">Archived</Badge> : null}
              </span>
              <span className="block text-xs text-muted-foreground sm:hidden">Attempt {run.attempt}</span>
            </TableRowHeader>
            <TableCell>
              <Link href={`/projects/${run.projectId}#${taskAnchorId(run.taskId)}`} className={LINK}>
                {run.taskTitle}
              </Link>
              <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{run.projectName}</span>
              {run.purpose === 'release_security_review' || run.purpose === 'release_qa_verification' ? (
                <span className="block text-xs text-muted-foreground">
                  {run.agent.name} is reviewing the release ({run.purpose === 'release_security_review' ? 'Security' : 'QA'}, candidate {run.round}).
                </span>
              ) : isReleaseRun(run) ? (
                <span className="block text-xs text-muted-foreground">{run.agent.name} — release pipeline: checks, staging and production run without a model call.</span>
              ) : run.purpose === 'security_review' || run.purpose === 'qa_review' ? (
                <span className="block text-xs text-muted-foreground">
                  {run.agent.name} is reviewing “{run.taskTitle}” ({run.purpose === 'security_review' ? 'Security' : 'QA'}, {roundWord(run.round)}).
                </span>
              ) : null}
            </TableCell>
            <TableCell className="hidden tabular-nums sm:table-cell">Attempt {run.attempt}</TableCell>
            <TableCell className="whitespace-nowrap tabular-nums">
              {run.startedAt ? (
                <time dateTime={run.startedAt} title={`Started ${formatDateTime(run.startedAt)}`}>
                  {formatElapsed(run.startedAt, now)}
                </time>
              ) : (
                'Not started'
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
