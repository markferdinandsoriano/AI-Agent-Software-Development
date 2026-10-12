import type { Metadata } from 'next';
import { pageCountSentence } from '@/lib/artifacts/format';
import Link from 'next/link';
import { z } from 'zod';
import { RUN_STATUSES } from '@aico/shared';
import { Badge, Button, Card, CardContent } from '@aico/ui';
import { RecentRuns } from '@/components/activity/recent-runs';
import { RunningNow } from '@/components/activity/running-now';
import { FilterSelect } from '@/components/filters/filter-select';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { getProjectOptions, loadRecentRuns, loadRunningNow } from '@/lib/data/live-pages';
import { loadAllAgents } from '@/lib/data/organization';
import { canManage, getActiveRole } from '@/lib/permissions';
import { runStatusBadge } from '@/lib/projects/format';
import { getMe } from '@/lib/session';
import { agentGroups } from '@/lib/tasks/agent-options';

export const metadata: Metadata = { title: 'Agent Activity' };

const TITLE = 'Agent Activity';
const DESCRIPTION = 'Runs in progress and every recent run, with tokens, cost and what happened during each run.';

type Props = { searchParams: Promise<{ agentId?: string; projectId?: string; status?: string; cursor?: string }> };

export default async function ActivityPage({ searchParams }: Props) {
  const params = await searchParams;
  const agentId = z.uuid().safeParse(params.agentId);
  const projectId = z.uuid().safeParse(params.projectId);
  const status = z.enum(RUN_STATUSES).safeParse(params.status);
  const cursor = z.uuid().safeParse(params.cursor);
  const filters = {
    agentId: agentId.success ? agentId.data : undefined,
    projectId: projectId.success ? projectId.data : undefined,
    status: status.success ? status.data : undefined,
  };
  const [me, running, recent, agents, projects] = await Promise.all([
    getMe(),
    loadRunningNow(),
    loadRecentRuns({ ...filters, cursor: cursor.success ? cursor.data : undefined }),
    loadAllAgents(),
    getProjectOptions(),
  ]);
  if (!running.ok || !recent.ok) {
    const error = !running.ok ? running.error : !recent.ok ? recent.error : null;
    return (
      <>
        <LiveRegion scope="activity" snapshot={null} />
        <PageHeader title={TITLE} description={DESCRIPTION} />
        {error ? <ApiErrorState error={error} /> : null}
      </>
    );
  }
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const filtered = Boolean(filters.agentId || filters.projectId || filters.status);
  const runningRuns = running.data.items;
  const recentRuns = recent.data.items;
  const reset = {
    resetKey: `${filters.agentId ?? ''}|${filters.projectId ?? ''}|${filters.status ?? ''}|${cursor.success ? cursor.data : ''}`,
    resetMessage:
      recentRuns.length === 0
        ? filtered
          ? 'No runs match these filters.'
          : 'No runs to show.'
        : pageCountSentence(recentRuns.length, recent.data.nextCursor !== null, 'run', 'runs'),
  };
  const snapshot = {
    running: runningRuns.map((run) => ({ id: run.id, agent: run.agent.name, task: run.taskTitle, purpose: run.purpose })),
    statuses: Object.fromEntries([...runningRuns, ...recentRuns].map((run) => [run.id, run.status])),
    // Phase 7 ux §2.4: a deferred run is announced as waiting, with its provider and window.
    deferrals: Object.fromEntries(recentRuns.flatMap((run) => (run.deferral ? [[run.id, { provider: run.deferral.provider, window: run.deferral.window }]] : []))),
  };
  const groups = agentGroups(agents.ok ? agents.data.agents : [], [...runningRuns, ...recentRuns].map((run) => ({ assignee: run.agent })));
  const projectOptions = projects.ok ? projects.data.items : [];
  const base = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) base.set(key, value);
  const pageHref = (next: string | null) => {
    const query = new URLSearchParams(base);
    if (next) query.set('cursor', next);
    const text = query.toString();
    return text ? `/activity?${text}` : '/activity';
  };

  return (
    <>
      <LiveRegion scope="activity" snapshot={snapshot} {...reset} />
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <div className="grid gap-6">
        <LiveLine className="-mt-4" />
        <section aria-labelledby="running-heading" className="grid gap-3">
          <h2 id="running-heading" className="flex items-center gap-2 text-lg font-semibold">
            Running now
            <Badge variant="neutral" className="tabular-nums">
              {runningRuns.length}
            </Badge>
          </h2>
          <Card>
            <CardContent className="pt-5">
              <RunningNow runs={runningRuns} renderedAt={new Date().toISOString()} />
            </CardContent>
          </Card>
        </section>
        <section aria-labelledby="recent-heading" className="grid gap-3">
          <h2 id="recent-heading" className="text-lg font-semibold">
            Recent runs
          </h2>
          <form role="search" aria-label="Filter runs" className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
            <FilterSelect param="agentId" label="Agent" value={filters.agentId ?? ''}>
              <option value="">All agents</option>
              {groups.map((group) => (
                <optgroup key={group.department} label={group.department}>
                  {group.agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </FilterSelect>
            <FilterSelect param="status" label="Status" value={filters.status ?? ''}>
              <option value="">All statuses</option>
              {RUN_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {runStatusBadge(value).label}
                </option>
              ))}
            </FilterSelect>
            <FilterSelect param="projectId" label="Project" value={filters.projectId ?? ''}>
              <option value="">All projects</option>
              {filters.projectId && !projectOptions.some((project) => project.id === filters.projectId) ? (
                <option value={filters.projectId}>{recentRuns[0]?.projectName ?? 'Selected project'}</option>
              ) : null}
              {projectOptions.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </FilterSelect>
            {filtered ? (
              <Link href="/activity" className="py-2 text-sm underline underline-offset-4">
                Clear filters
              </Link>
            ) : null}
          </form>
          <Card>
            <CardContent className="grid gap-4 pt-5">
              {recentRuns.length === 0 ? (
                cursor.success ? (
                  <EmptyState title="No older runs" description="You’ve reached the first run." />
                ) : filtered ? (
                  <p className="text-sm text-muted-foreground">
                    No runs match these filters.{' '}
                    <Link href="/activity" className="underline underline-offset-4">
                      Clear filters
                    </Link>
                  </p>
                ) : (
                  <EmptyState
                    title="No runs yet"
                    description="Runs appear here when agents start work on a project."
                    action={
                      manage ? (
                        <Button asChild>
                          <Link href="/projects/new">New project</Link>
                        </Button>
                      ) : undefined
                    }
                  />
                )
              ) : (
                <RecentRuns runs={recentRuns} manage={manage} />
              )}
              <p role="status" className="sr-only">
                {cursor.success ? 'Showing older runs' : 'Showing the newest runs'}
              </p>
              <nav aria-label="Run pages" className="flex gap-2 empty:hidden">
                {cursor.success ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={pageHref(null)}>Newest runs</Link>
                  </Button>
                ) : null}
                {recent.data.nextCursor ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={pageHref(recent.data.nextCursor)}>Older runs</Link>
                  </Button>
                ) : null}
              </nav>
            </CardContent>
          </Card>
        </section>
      </div>
    </>
  );
}
