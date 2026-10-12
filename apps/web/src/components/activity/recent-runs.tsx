'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useRef, useState } from 'react';
import { type ActivityRun, type RunEvent, runEventListResponseSchema } from '@aico/shared';
import { Button, Skeleton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { RunStatusBadge, TestTransportBadge } from '@/components/projects/status-badges';
import { formatDateTime } from '@/lib/format';
import { failureExplanation, formatDuration, formatTokens, madeNoModelCall, needsInputExplanation, taskAnchorId } from '@/lib/projects/format';
import { apiEquivalentText } from '@/lib/usage/format';
import { roundWord, runPurposeWord } from '@/lib/quality/format';
import { isReleaseReviewPurpose, isReleaseRun, releaseRunLabel } from '@/lib/runs/release';
import { describeRunEvent } from '@/lib/runs/format';

const COLUMNS = 8;
const WIDE = 'hidden sm:table-cell';
const LINK = 'inline-block py-0.5 underline underline-offset-4 [overflow-wrap:anywhere]';

type Events = { state: 'loading' } | { state: 'error' } | { state: 'loaded'; items: RunEvent[]; truncated: boolean };

async function fetchEvents(runId: string): Promise<Events> {
  try {
    const response = await fetch(`/api/runs/${runId}/events`, { cache: 'no-store' });
    const parsed = runEventListResponseSchema.safeParse(response.ok ? await response.json() : null);
    return parsed.success ? { state: 'loaded', items: parsed.data.items, truncated: parsed.data.truncated } : { state: 'error' };
  } catch {
    return { state: 'error' };
  }
}

function Timeline({ run, events, onRetry }: { run: ActivityRun; events: Events | undefined; onRetry: () => void }) {
  const loading = !events || events.state === 'loading';
  return (
    <div id={`run-${run.id}-events`} role="group" aria-labelledby={`run-${run.id}-toggle`} aria-busy={loading || undefined} className="grid gap-2 py-1">
      {/* Mounted before any failure text, so the failure is announced (SC 4.1.3); loading stays silent. */}
      <div role="status" className="empty:hidden">
        {events?.state === 'error' ? <p className="text-sm">Couldn’t load the events for this run.</p> : null}
      </div>
      {loading ? (
        <>
          <p className="text-sm text-muted-foreground">Loading events…</p>
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-4 w-full max-w-md" />
          ))}
        </>
      ) : events.state === 'error' ? (
        <div>
          <Button variant="outline" size="sm" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : events.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No events were recorded for this run.</p>
      ) : (
        <>
          <ol className="grid gap-1.5">
            {events.items.map((event) => (
              <li key={event.id} className="grid gap-0.5 text-sm sm:grid-cols-[6.5rem_1fr] sm:gap-3">
                <time dateTime={event.createdAt} className="text-xs text-muted-foreground tabular-nums sm:pt-0.5">
                  {event.createdAt.slice(11, 19)} UTC
                </time>
                <span className="[overflow-wrap:anywhere]">{describeRunEvent(event, run.agent.name)}</span>
              </li>
            ))}
          </ol>
          {events.truncated ? <p className="text-xs text-muted-foreground">Showing the first 200 events.</p> : null}
        </>
      )}
    </div>
  );
}

/**
 * Recent runs with an expandable event timeline per run (ux spec §4.3–4.4). Open rows and loaded events are kept by
 * run id across live refreshes; an open timeline is refetched when its run changes.
 */
export function RecentRuns({ runs, manage = false }: { runs: ActivityRun[]; manage?: boolean }) {
  const byId = new Map(runs.map((run) => [run.id, run]));
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [events, setEvents] = useState<Record<string, Events>>({});
  const signatures = useRef(new Map<string, string>());

  function load(runId: string, quiet = false) {
    if (!quiet) setEvents((current) => ({ ...current, [runId]: { state: 'loading' } }));
    void fetchEvents(runId).then((result) => {
      if (quiet && result.state === 'error') return;
      setEvents((current) => ({ ...current, [runId]: result }));
    });
  }

  useEffect(() => {
    for (const run of runs) {
      const signature = `${run.status}|${run.costUsd}|${run.finishedAt ?? ''}`;
      const previous = signatures.current.get(run.id);
      signatures.current.set(run.id, signature);
      if (previous !== undefined && previous !== signature && open.has(run.id)) load(run.id, true);
    }
    // Only a change in the runs (a live refresh) triggers a refetch, not opening a row.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runs]);

  function toggle(runId: string) {
    const next = new Set(open);
    if (next.has(runId)) next.delete(runId);
    else {
      next.add(runId);
      const current = events[runId];
      if (!current || current.state === 'error') load(runId);
    }
    setOpen(next);
  }

  // Not "Recent runs": the page section already has that name, and two regions must not share one.
  return (
    <Table containerLabel="Recent runs table">
      <TableHeader>
        <TableRow>
          <TableHead>Run</TableHead>
          <TableHead className={WIDE}>Agent</TableHead>
          <TableHead>Task</TableHead>
          <TableHead className={WIDE}>Attempt</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className={WIDE}>Duration</TableHead>
          <TableHead className={WIDE}>Tokens</TableHead>
          <TableHead className="text-right">API-equivalent cost</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((run) => {
          const isOpen = open.has(run.id);
          const explanation =
            failureExplanation(run, { role: run.agent.role, purpose: run.purpose, manage, agentName: run.agent.name }) ??
            (run.status === 'needs_input'
              ? isReleaseRun(run)
                ? 'The release is verified and waits for a production decision. It made no model call.'
                : needsInputExplanation()
              : null);
          const releaseLabel = releaseRunLabel(run);
          const releaseRun = isReleaseRun(run);
          const purpose = runPurposeWord(run.purpose);
          const parent = run.parentRunId ? byId.get(run.parentRunId) : undefined;
          const duration = formatDuration(run);
          const started = run.startedAt ? formatDateTime(run.startedAt) : null;
          const Chevron = isOpen ? ChevronDown : ChevronRight;
          // A release run makes no model call (§13.1): "No model call" instead of zeros.
          // A deferred or refused run can end before any call too (Phase 7 ux §4.4, §7.2).
          const noCall = (releaseRun && run.inputTokens === 0 && run.outputTokens === 0) || madeNoModelCall(run);
          const tokens = noCall ? 'No model call' : `${formatTokens(run.inputTokens)} in / ${formatTokens(run.outputTokens)} out`;
          return (
            <Fragment key={run.id}>
              <TableRow className={explanation || isOpen ? 'border-b-0' : undefined}>
                <TableRowHeader className="whitespace-nowrap">
                  <button
                    id={`run-${run.id}-toggle`}
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={`run-${run.id}-events`}
                    aria-label={started ? `Events for the run started ${started}` : 'Events for a run that has not started'}
                    onClick={() => toggle(run.id)}
                    className="inline-flex items-center gap-1 rounded-sm py-1 text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <Chevron aria-hidden="true" className="size-4 shrink-0" />
                    {run.startedAt ? <time dateTime={run.startedAt}>{started}</time> : 'Not started'}
                  </button>
                  {releaseLabel ? (
                    <span className="block text-xs text-muted-foreground">{releaseLabel}</span>
                  ) : purpose ? (
                    <span className="block text-xs text-muted-foreground">
                      {purpose} · {roundWord(run.round)}
                    </span>
                  ) : null}
                </TableRowHeader>
                <TableCell className={WIDE}>
                  <Link href={`/organization/agents/${run.agent.id}`} className={LINK}>
                    {run.agent.name}
                  </Link>
                </TableCell>
                <TableCell className="min-w-40">
                  <Link href={`/projects/${run.projectId}#${taskAnchorId(run.taskId)}`} className={LINK}>
                    {run.taskTitle}
                  </Link>
                  <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{run.projectName}</span>
                  {isReleaseReviewPurpose(run.purpose) && run.parentRunId ? (
                    <span className="block text-xs text-muted-foreground">
                      Reviewing the release{' '}
                      {parent ? (
                        <a href={`#run-${parent.id}-toggle`} className="inline-block py-0.5 underline underline-offset-4">
                          (the release run)
                        </a>
                      ) : null}
                    </span>
                  ) : purpose && run.parentRunId ? (
                    <span className="block text-xs text-muted-foreground">
                      Reviewing{' '}
                      {parent ? (
                        <a href={`#run-${parent.id}-toggle`} className="inline-block py-0.5 underline underline-offset-4">
                          {parent.agent.name}’s run
                        </a>
                      ) : (
                        'the coding run'
                      )}
                    </span>
                  ) : null}
                  <span className="block text-xs text-muted-foreground sm:hidden">
                    {run.agent.name} · attempt {run.attempt}
                  </span>
                </TableCell>
                <TableCell className={`${WIDE} tabular-nums`}>{run.attempt}</TableCell>
                <TableCell>
                  <RunStatusBadge status={run.status} />
                </TableCell>
                <TableCell className={`${WIDE} whitespace-nowrap tabular-nums`}>{duration ?? '—'}</TableCell>
                <TableCell className={`${WIDE} whitespace-nowrap tabular-nums`}>{tokens}</TableCell>
                <TableCell className="text-right tabular-nums">
                  <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                    <span className="text-muted-foreground">{noCall ? 'No model call' : apiEquivalentText(run.costUsd, run.costPartial)}</span>
                    {run.transport === 'fake' ? <TestTransportBadge /> : null}
                  </span>
                  <span className="block text-xs text-muted-foreground sm:hidden">{tokens}</span>
                </TableCell>
              </TableRow>
              {explanation ? (
                <TableRow className={isOpen ? 'border-b-0' : undefined}>
                  <TableCell colSpan={COLUMNS} className="pt-0 text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
                    {explanation}
                    {run.status === 'deferred' && manage ? (
                      <>
                        {' '}
                        <Link href="/usage#subscriptions-heading" className={`${LINK} min-h-6`}>
                          See usage
                        </Link>
                      </>
                    ) : null}
                    {run.status === 'needs_input' ? (
                      <>
                        {' '}
                        <Link href={run.qualityGateApprovalId ? `/approvals#approval-${run.qualityGateApprovalId}` : releaseRun ? `/projects/${run.projectId}#${taskAnchorId(run.taskId)}` : '/approvals'} className={LINK}>
                          {manage ? 'Review the decision' : 'View the decision'}
                        </Link>
                      </>
                    ) : null}
                  </TableCell>
                </TableRow>
              ) : null}
              {isOpen ? (
                <TableRow>
                  <TableCell colSpan={COLUMNS} className="pt-0">
                    <Timeline run={run} events={events[run.id]} onRetry={() => load(run.id)} />
                  </TableCell>
                </TableRow>
              ) : null}
            </Fragment>
          );
        })}
      </TableBody>
    </Table>
  );
}
