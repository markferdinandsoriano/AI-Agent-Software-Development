import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { catalogEntry, type UsageRange, USAGE_RANGES, type UsageResponse, type UsageSubscriptionsResponse } from '@aico/shared';
import { Card, CardContent, CardHeader, CardTitle, cn } from '@aico/ui';
import { HashFocus } from '@/components/artifacts/anchor';
import { RefreshAt } from '@/components/live/live-events';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { type BreakdownGroup, BreakdownTable } from '@/components/usage/breakdown-table';
import { SubscriptionsSection, SubscriptionsViewerLine } from '@/components/usage/subscriptions-section';
import type { ApiResult } from '@/lib/api/request';
import { getUsage, getUsageSubscriptions } from '@/lib/data/live-pages';
import type { UsageSnapshot } from '@/lib/live/announcements';
import { canManage, getActiveRole } from '@/lib/permissions';
import { formatTokens, formatUsd } from '@/lib/projects/format';
import { getMe } from '@/lib/session';
import { cacheTokens, cardState, providerTitle } from '@/lib/usage/format';
import { earliestFuture, usageLiveOptions, USAGE_RESET_OFFSET_MS } from '@/lib/usage/schedule';

export const metadata: Metadata = { title: 'Usage' };

const TITLE = 'Usage';
const DESCRIPTION = 'How much of your AI subscriptions your agents have used, and where that usage went.';
const RANGES: { range: UsageRange; label: string }[] = [
  { range: 'today', label: 'Today' },
  { range: '30d', label: 'Last 30 days' },
];

type Props = { searchParams: Promise<{ range?: string }> };

/** The page's live snapshot: card states only (ux §2.4); figures are never announced, and a Viewer has no cards. */
function usageSnapshot(subscriptions: ApiResult<UsageSubscriptionsResponse> | null): UsageSnapshot {
  if (!subscriptions?.ok) return { providers: [] };
  const now = new Date(subscriptions.data.now);
  return {
    providers: subscriptions.data.providers.map((card) => {
      const state = cardState(card, now);
      const windows = card.windows ? [card.windows.five_hour, card.windows.seven_day] : [];
      const exhausted = state === 'limit_reached' ? windows.find((window) => window !== null && window.resetsAt === card.exhaustedUntil) : undefined;
      return { provider: card.provider, state, window: exhausted?.window ?? null };
    }),
  };
}

/** The earliest future reset or end of exhaustion on the cards: the page refreshes once, 10 s after it (ux §2.3). */
function nextReset(subscriptions: ApiResult<UsageSubscriptionsResponse> | null): string | null {
  if (!subscriptions?.ok) return null;
  const now = new Date(subscriptions.data.now);
  return earliestFuture(
    subscriptions.data.providers.flatMap((card) => [card.exhaustedUntil, card.windows?.five_hour?.resetsAt, card.windows?.seven_day?.resetsAt]),
    now,
  );
}

function Figure({ label, children, muted = false }: { label: string; children: ReactNode; muted?: boolean }) {
  return (
    <div className="grid min-w-0 gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('tabular-nums [overflow-wrap:anywhere]', muted ? 'text-sm text-muted-foreground' : 'text-base font-medium')}>{children}</dd>
    </div>
  );
}

function ApiEquivalent({ cost, partial }: { cost: string | null; partial: boolean }) {
  if (cost === null) return <>Not reported</>;
  return (
    <>
      {formatUsd(cost)}
      {partial ? (
        <>
          {' '}partial<span className="sr-only"> (some runs didn’t report a cost)</span>
        </>
      ) : null}
    </>
  );
}

function modelGroups(usage: UsageResponse): BreakdownGroup[] {
  return usage.byProvider.map((provider) => {
    const title = providerTitle(provider.provider) ?? provider.provider;
    return {
      key: provider.provider,
      subtotal: { ...provider, key: `provider-${provider.provider}`, name: `${title}, all models` },
      rows: usage.byModel
        .filter((row) => row.provider === provider.provider)
        .map((row) => {
          const entry = catalogEntry(row.model);
          return entry
            ? { ...row, key: `${row.provider}/${row.model}`, name: entry.label, detail: row.model }
            : { ...row, key: `${row.provider}/${row.model}`, name: row.model, mono: true };
        }),
    };
  });
}

/**
 * Usage (Phase 7 ux §3): the subscription windows of the AI providers this organization's agents use (Owners and
 * Admins), then usage by provider and model, agent, project and department for everyone. Cost appears only as the
 * secondary API-equivalent figure; no dollar limit exists.
 */
export default async function UsagePage({ searchParams }: Props) {
  const requested = (await searchParams).range;
  const range: UsageRange = USAGE_RANGES.find((value) => value === requested) ?? 'today';
  const me = await getMe();
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  // Viewers never request the windows (edge 17); each request fails on its own.
  const [usage, subscriptions] = await Promise.all([getUsage(range), manage ? getUsageSubscriptions() : Promise.resolve(null)]);
  if (!usage.ok) {
    return (
      <>
        <LiveRegion scope="usage" snapshot={null} live={usageLiveOptions(range)} />
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <ApiErrorState error={usage.error} />
      </>
    );
  }
  const { totals } = usage.data;
  const rangeLabel = range === 'today' ? 'today (UTC)' : 'the last 30 days (UTC)';
  const cache = cacheTokens(totals);

  return (
    <>
      <LiveRegion scope="usage" snapshot={usageSnapshot(subscriptions)} live={usageLiveOptions(range)} />
      <HashFocus />
      <RefreshAt at={nextReset(subscriptions)} offsetMs={USAGE_RESET_OFFSET_MS} />
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <div className="grid gap-6">
        <LiveLine className="-mt-4" polling={usageLiveOptions(range)?.poll !== false} />
        {subscriptions ? <SubscriptionsSection result={subscriptions} /> : <SubscriptionsViewerLine />}
        <section aria-labelledby="totals-heading" className="grid gap-4">
          <h2 id="totals-heading" className="sr-only">
            Totals
          </h2>
          <nav aria-label="Usage period" className="border-b border-border">
            <ul className="-mb-px flex gap-4">
              {RANGES.map((item) => (
                <li key={item.range}>
                  <Link
                    href={`/usage?range=${item.range}`}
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
            <Figure label="Runs started">{formatTokens(totals.runCount)}</Figure>
            <Figure label="Input tokens">{formatTokens(totals.inputTokens)}</Figure>
            <Figure label="Output tokens">{formatTokens(totals.outputTokens)}</Figure>
            {cache > 0 ? <Figure label="Cache tokens">{formatTokens(cache)}</Figure> : null}
            <Figure label="API-equivalent cost" muted>
              <ApiEquivalent cost={totals.apiEquivalentCostUsd} partial={totals.costPartial} />
            </Figure>
          </dl>
          <div className="grid gap-1 text-xs text-muted-foreground">
            <p>{range === 'today' ? 'Today (UTC).' : 'The last 30 days, including today (UTC).'}</p>
            <p>
              API-equivalent cost is what these calls would cost at API prices, as the Claude CLI reports it. A subscription doesn’t charge it and nothing
              limits it. Codex doesn’t report one.
            </p>
          </div>
        </section>
        <Card aria-labelledby="by-model-heading">
          <CardHeader>
            <CardTitle id="by-model-heading">By provider and model</CardTitle>
          </CardHeader>
          <CardContent>
            <BreakdownTable noun="provider and model" rangeLabel={rangeLabel} groups={modelGroups(usage.data)} totals={totals} />
          </CardContent>
        </Card>
        <Card aria-labelledby="by-agent-heading">
          <CardHeader>
            <CardTitle id="by-agent-heading">By agent</CardTitle>
          </CardHeader>
          <CardContent>
            <BreakdownTable
              noun="agent"
              rangeLabel={rangeLabel}
              rows={usage.data.byAgent.map((row) => ({ ...row, key: row.agentId, href: `/organization/agents/${row.agentId}` }))}
              totals={totals}
            />
          </CardContent>
        </Card>
        <div className="grid gap-6 lg:grid-cols-2">
          <Card aria-labelledby="by-project-heading">
            <CardHeader>
              <CardTitle id="by-project-heading">By project</CardTitle>
            </CardHeader>
            <CardContent>
              <BreakdownTable
                noun="project"
                rangeLabel={rangeLabel}
                rows={usage.data.byProject.map((row) => ({ ...row, key: row.projectId, href: `/projects/${row.projectId}` }))}
                totals={totals}
              />
            </CardContent>
          </Card>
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
        </div>
      </div>
    </>
  );
}
