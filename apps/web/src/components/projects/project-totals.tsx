import type { ProjectDetail } from '@aico/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { formatTokens, formatUsd } from '@/lib/projects/format';
import { TestTransportBadge } from './status-badges';

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid min-w-0 gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-base font-medium tabular-nums">{value}</dd>
    </div>
  );
}

/** The API's project totals (every run of every task), so they reconcile with the run rows below. */
export function ProjectTotals({ project }: { project: ProjectDetail }) {
  const { totals } = project;
  const fake = project.runs.some((run) => run.transport === 'fake');
  const cache = totals.cacheReadTokens > 0 || totals.cacheWriteTokens > 0;
  return (
    <Card aria-labelledby="totals-heading">
      <CardHeader>
        <CardTitle id="totals-heading">Cost and usage</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div className="col-span-2 grid min-w-0 gap-0.5 sm:col-span-4">
            <dt className="text-xs text-muted-foreground">Total cost</dt>
            <dd className="flex flex-wrap items-center gap-2">
              <span className="text-2xl font-semibold tabular-nums">{formatUsd(totals.costUsd)}</span>
              {fake ? <TestTransportBadge /> : null}
            </dd>
          </div>
          <Figure label="Runs" value={formatTokens(totals.runCount)} />
          <Figure label="Input tokens" value={formatTokens(totals.inputTokens)} />
          <Figure label="Output tokens" value={formatTokens(totals.outputTokens)} />
          {cache ? (
            <>
              <Figure label="Cache read tokens" value={formatTokens(totals.cacheReadTokens)} />
              <Figure label="Cache write tokens" value={formatTokens(totals.cacheWriteTokens)} />
            </>
          ) : null}
        </dl>
        <p className="text-xs text-muted-foreground">
          Includes every run, including failed and retried ones. Costs are reported by the model transport for each run.
        </p>
      </CardContent>
    </Card>
  );
}
