import type { Metadata } from 'next';
import Link from 'next/link';
import { type UsageRange, USAGE_RANGES } from '@aico/shared';
import { Card, CardContent, CardHeader, CardTitle, cn } from '@aico/ui';
import { AgentsAtRisk } from '@/components/budget/agents-at-risk';
import { BreakdownTable } from '@/components/budget/breakdown-table';
import { LimitMeter } from '@/components/budget/limit-meter';
import { LimitsForm } from '@/components/budget/limits-form';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getUsage } from '@/lib/data/live-pages';
import { canManage, getActiveRole, isOwner } from '@/lib/permissions';
import { formatTokens, formatUsd } from '@/lib/projects/format';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Budget and Usage' };

const TITLE = 'Budget and Usage';
const DESCRIPTION = 'What your AI organization spent, where it went, and the limits that stop spending.';
const RANGES: { range: UsageRange; label: string }[] = [
  { range: 'today', label: 'Today' },
  { range: '30d', label: 'Last 30 days' },
];

type Props = { searchParams: Promise<{ range?: string }> };

function Figure({ label, value, large = false, className }: { label: string; value: string; large?: boolean; className?: string }) {
  return (
    <div className={cn('grid min-w-0 gap-0.5', className)}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('tabular-nums', large ? 'text-2xl font-semibold' : 'text-base font-medium')}>{value}</dd>
    </div>
  );
}

export default async function BudgetPage({ searchParams }: Props) {
  const requested = (await searchParams).range;
  const range: UsageRange = USAGE_RANGES.find((value) => value === requested) ?? 'today';
  const [me, usage] = await Promise.all([getMe(), getUsage(range)]);
  if (!usage.ok) {
    return (
      <>
        <LiveRegion scope="budget" snapshot={null} />
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <ApiErrorState error={usage.error} />
      </>
    );
  }
  const role = getActiveRole(me);
  const owner = role !== undefined && isOwner(role);
  const manage = role !== undefined && canManage(role);
  const { totals, limits } = usage.data;
  const snapshot = {
    organizationState: limits.organizationState,
    agents: limits.agents.map((agent) => ({ id: agent.agentId, name: agent.name, state: agent.state })),
  };
  const rangeLabel = range === 'today' ? 'today (UTC)' : 'the last 30 days (UTC)';

  return (
    <>
      <LiveRegion scope="budget" snapshot={snapshot} />
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <div className="grid gap-6">
        <LiveLine className="-mt-4" />
        <Card aria-labelledby="org-limit-heading">
          <CardHeader>
            <CardTitle id="org-limit-heading">Today’s organization limit</CardTitle>
          </CardHeader>
          <CardContent>
            <LimitMeter limits={limits} owner={owner} />
          </CardContent>
        </Card>
        <Card aria-labelledby="agents-limit-heading">
          <CardHeader>
            <CardTitle id="agents-limit-heading">Agents near or over their limit</CardTitle>
          </CardHeader>
          <CardContent>
            <AgentsAtRisk agents={limits.agents} manage={manage} />
          </CardContent>
        </Card>
        <section aria-labelledby="totals-heading" className="grid gap-4">
          <h2 id="totals-heading" className="sr-only">
            Totals
          </h2>
          <nav aria-label="Usage period" className="border-b border-border">
            <ul className="-mb-px flex gap-4">
              {RANGES.map((item) => (
                <li key={item.range}>
                  <Link
                    href={`/budget?range=${item.range}`}
                    scroll={false}
                    aria-current={item.range === range ? 'page' : undefined}
                    className={cn(
                      'inline-block whitespace-nowrap border-b-2 px-1 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                      item.range === range ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Figure label="Total cost" value={formatUsd(totals.costUsd)} large className="col-span-2 sm:col-span-4" />
            <Figure label="Runs started" value={formatTokens(totals.runCount)} />
            <Figure label="Input tokens" value={formatTokens(totals.inputTokens)} />
            <Figure label="Output tokens" value={formatTokens(totals.outputTokens)} />
          </dl>
          <div className="grid gap-1 text-xs text-muted-foreground">
            <p>{range === 'today' ? 'Today (UTC).' : 'The last 30 days, including today (UTC).'}</p>
            <p>Costs are reported by the model transport for each call. A call stopped mid-way by a cancel has no reported cost and isn’t included.</p>
          </div>
        </section>
        {[
          {
            noun: 'project',
            title: 'By project',
            rows: usage.data.byProject.map((row) => ({ ...row, key: row.projectId, href: `/projects/${row.projectId}` })),
          },
          {
            noun: 'agent',
            title: 'By agent',
            rows: usage.data.byAgent.map((row) => ({ ...row, key: row.agentId, href: `/organization/agents/${row.agentId}` })),
          },
        ].map((table) => (
          <Card key={table.noun} aria-labelledby={`by-${table.noun}-heading`}>
            <CardHeader>
              <CardTitle id={`by-${table.noun}-heading`}>{table.title}</CardTitle>
            </CardHeader>
            <CardContent>
              <BreakdownTable noun={table.noun} rangeLabel={rangeLabel} rows={table.rows} totals={totals} />
            </CardContent>
          </Card>
        ))}
        <div className="grid gap-6 lg:grid-cols-2">
          <Card aria-labelledby="by-department-heading">
            <CardHeader>
              <CardTitle id="by-department-heading">By department</CardTitle>
            </CardHeader>
            <CardContent>
              <BreakdownTable
                noun="department"
                rangeLabel={rangeLabel}
                rows={usage.data.byDepartment.map((row) => ({ ...row, key: row.departmentId }))}
                totals={totals}
                note={<p className="text-xs text-muted-foreground">Agents are counted in the department they’re in now, not where they were when they ran.</p>}
              />
            </CardContent>
          </Card>
          <Card aria-labelledby="by-model-heading">
            <CardHeader>
              <CardTitle id="by-model-heading">By model</CardTitle>
            </CardHeader>
            <CardContent>
              <BreakdownTable
                noun="model"
                rangeLabel={rangeLabel}
                rows={usage.data.byModel.map((row) => ({ ...row, key: row.model, name: row.model, mono: true }))}
                totals={totals}
              />
            </CardContent>
          </Card>
        </div>
        <Card aria-labelledby="limits-heading">
          <CardHeader>
            <CardTitle id="limits-heading" tabIndex={-1} className="outline-none">
              Limits and approvals
            </CardTitle>
          </CardHeader>
          <CardContent>
            {owner ? (
              <LimitsForm limitUsd={limits.organizationDailyLimitUsd} requirePlanApproval={limits.requirePlanApproval} spentTodayUsd={limits.organizationSpentTodayUsd} />
            ) : (
              <div className="grid gap-3">
                <dl className="grid gap-3 text-sm sm:grid-cols-2">
                  <div className="grid gap-0.5">
                    <dt className="text-xs text-muted-foreground">Organization daily cost limit</dt>
                    <dd className="tabular-nums">{limits.organizationDailyLimitUsd ? `$${limits.organizationDailyLimitUsd}` : 'No limit'}</dd>
                  </div>
                  <div className="grid gap-0.5">
                    <dt className="text-xs text-muted-foreground">Plan approval</dt>
                    <dd>{limits.requirePlanApproval ? 'Required before delegated tasks run' : 'Not required'}</dd>
                  </div>
                </dl>
                <p className="text-xs text-muted-foreground">Only the owner can change these.</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
