import type { ReactNode } from 'react';
import type { ProjectDetail } from '@aico/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { formatTokens, formatUsd } from '@/lib/projects/format';
import { cn } from '@aico/ui';
import { TestTransportBadge } from './status-badges';

function Figure({ label, children, muted = false }: { label: string; children: ReactNode; muted?: boolean }) {
  return (
    <div className="grid min-w-0 gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('flex flex-wrap items-center gap-2 tabular-nums', muted ? 'text-sm text-muted-foreground' : 'text-base font-medium')}>{children}</dd>
    </div>
  );
}

/**
 * The API's project totals (every run of every task), so they reconcile with the run rows below. Phase 7 ux §8.26: usage
 * first; the API-equivalent cost is a muted figure like the others, never the largest.
 */
export function ProjectTotals({ project }: { project: ProjectDetail }) {
  const { totals } = project;
  const fake = project.runs.some((run) => run.transport === 'fake');
  const cache = totals.cacheReadTokens > 0 || totals.cacheWriteTokens > 0;
  return (
    <Card aria-labelledby="totals-heading">
      <CardHeader>
        <CardTitle id="totals-heading">Usage</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Figure label="Runs">{formatTokens(totals.runCount)}</Figure>
          <Figure label="Input tokens">{formatTokens(totals.inputTokens)}</Figure>
          <Figure label="Output tokens">{formatTokens(totals.outputTokens)}</Figure>
          {cache ? (
            <>
              <Figure label="Cache read tokens">{formatTokens(totals.cacheReadTokens)}</Figure>
              <Figure label="Cache write tokens">{formatTokens(totals.cacheWriteTokens)}</Figure>
            </>
          ) : null}
          <Figure label="API-equivalent cost" muted>
            <span>
              {totals.costUsd === null ? (
                'Not reported'
              ) : (
                <>
                  {formatUsd(totals.costUsd)}
                  {totals.costPartial ? (
                    <>
                      {' '}partial<span className="sr-only"> (some runs didn’t report a cost)</span>
                    </>
                  ) : null}
                </>
              )}
            </span>
            {fake ? <TestTransportBadge /> : null}
          </Figure>
        </dl>
        <p className="text-xs text-muted-foreground">
          Includes every run, including failed, retried and deferred ones. API-equivalent cost is reported by the Claude CLI for each call; a
          subscription doesn’t charge it. Codex doesn’t report one.
        </p>
      </CardContent>
    </Card>
  );
}
