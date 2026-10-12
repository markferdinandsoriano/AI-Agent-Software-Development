import type { Metadata } from 'next';
import Link from 'next/link';
import { Button, Card, CardContent } from '@aico/ui';
import { DefectCounts } from '@/components/defects/defect-counts';
import { DefectFilters } from '@/components/defects/defect-filters';
import { DefectTable } from '@/components/defects/defect-table';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { pageCountSentence } from '@/lib/artifacts/format';
import { loadDefects } from '@/lib/data/defects';
import { getProjectOptions } from '@/lib/data/live-pages';
import { defectsHref, parseDefectFilters } from '@/lib/quality/defects';
import type { Option } from '@/lib/tasks/agent-options';

export const metadata: Metadata = { title: 'Defects' };

const TITLE = 'Defects';
const DESCRIPTION =
  'Problems found by the security and QA reviews, the dependency audit and the secret scan. A blocking defect stops its pull request from merging until a later review reports it fixed or an owner or admin accepts it.';
const LINK = 'underline underline-offset-4';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * Defects (Phase 5 ux §6.1–6.3): filters applied on change, the API's facet counts, a table newest first and cursor
 * pages of 50. Every role reads the same page; defects can't be created by a user, so the empty page has no action.
 */
export default async function DefectsPage({ searchParams }: Props) {
  const filters = parseDefectFilters(await searchParams);
  const [page, projects] = await Promise.all([loadDefects(filters), getProjectOptions()]);
  const liveFilters = { projectId: filters.projectId, pullRequestId: filters.pullRequestId, taskId: filters.taskId };
  if (!page.ok) {
    return (
      <>
        <LiveRegion scope="defects" filters={liveFilters} snapshot={null} />
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <ApiErrorState error={page.error} />
      </>
    );
  }
  const { items, counts, nextCursor } = page.data;
  const filtered = Boolean(filters.projectId || filters.status || filters.severity || filters.source || filters.pullRequestId || filters.taskId || filters.releaseId);
  const snapshot = { newest: !filters.cursor, items: items.map((item) => ({ id: item.id, status: item.status })) };
  const reset = {
    resetKey: [filters.projectId, filters.status, filters.severity, filters.source, filters.pullRequestId, filters.taskId, filters.releaseId].map((v) => v ?? '').join('|'),
    resetMessage: items.length === 0 ? 'No defects match these filters.' : pageCountSentence(items.length, nextCursor !== null, 'defect', 'defects'),
  };
  const live = <LiveRegion scope="defects" filters={liveFilters} snapshot={snapshot} {...reset} />;

  if (items.length === 0 && !filtered && !filters.cursor) {
    return (
      <>
        {live}
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <LiveLine className="-mt-4 mb-4" />
        <EmptyState
          title="No defects yet"
          description="Defects are recorded when a pull request’s security or QA review, dependency audit or secret scan finds a problem. Reviews run on every pull request once its checks pass."
        />
      </>
    );
  }

  const projectOptions: Option[] = projects.ok ? projects.data.items.map((project) => ({ id: project.id, label: project.name })) : [];
  if (filters.projectId && !projectOptions.some((option) => option.id === filters.projectId)) {
    projectOptions.unshift({ id: filters.projectId, label: items[0]?.project.name ?? 'Selected project' });
  }
  const first = items[0];
  const context = filters.releaseId
    ? first?.release && first.release.id === filters.releaseId
      ? `Showing defects of release ${first.release.tag}`
      : 'Showing defects of one release'
    : filters.pullRequestId
    ? first?.pullRequest && first.pullRequest.id === filters.pullRequestId
      ? `Showing defects of pull request #${first.pullRequest.number}`
      : 'Showing defects of one pull request'
    : filters.taskId
      ? first && first.task.id === filters.taskId
        ? `Showing defects of “${first.task.title}”`
        : 'Showing defects of one task'
      : null;
  const from = defectsHref(filters);

  return (
    <>
      {live}
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <div className="grid gap-4">
        <LiveLine className="-mt-4" />
        <DefectFilters projects={projectOptions} filters={filters} context={context} />
        <DefectCounts counts={counts} />
        <Card>
          <CardContent className="grid gap-4 pt-5">
            {items.length > 0 ? (
              <DefectTable items={items} from={from} />
            ) : filters.cursor ? (
              <EmptyState title="No older defects" description="You’ve reached the first defect." />
            ) : (
              <p className="text-sm text-muted-foreground">
                No defects match these filters.{' '}
                <Link href="/defects" className={LINK}>
                  Clear filters
                </Link>
              </p>
            )}
            <p role="status" className="sr-only">
              {filters.cursor ? 'Showing older defects' : 'Showing the newest defects'}
            </p>
            <nav aria-label="Defect pages" className="flex gap-2 empty:hidden">
              {filters.cursor ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={defectsHref({ ...filters, cursor: undefined })}>Newest defects</Link>
                </Button>
              ) : null}
              {nextCursor ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={defectsHref({ ...filters, cursor: nextCursor })}>Older defects</Link>
                </Button>
              ) : null}
            </nav>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
