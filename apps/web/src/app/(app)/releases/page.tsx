import type { Metadata } from 'next';
import Link from 'next/link';
import { Button, Card, CardContent } from '@aico/ui';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { ReleaseFilters } from '@/components/releases/release-filters';
import { ReleaseTable } from '@/components/releases/release-table';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { pageCountSentence } from '@/lib/artifacts/format';
import { getProjectOptions } from '@/lib/data/live-pages';
import { getOrganizationSettings } from '@/lib/data/organization';
import { loadReleases } from '@/lib/data/releases';
import { getActiveRole, isOwner } from '@/lib/permissions';
import { parseReleaseFilters, releasesHref } from '@/lib/releases/filters';
import { getMe } from '@/lib/session';
import type { Option } from '@/lib/tasks/agent-options';

export const metadata: Metadata = { title: 'Releases' };

const TITLE = 'Releases';
const DESCRIPTION =
  'Each release is an image built from a commit on the project’s target branch after install, build, lint, test and the dependency audit passed there. It goes to staging first, then to production under the release policy.';
const LINK = 'underline underline-offset-4';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * Releases (Phase 6 ux §4): filters applied on change, newest first, cursor pages of 50. Releases aren't created here
 * (V-5): a project's release is cut when its engineering tasks merge, or from its project page.
 */
export default async function ReleasesPage({ searchParams }: Props) {
  const filters = parseReleaseFilters(await searchParams);
  const [me, page, projects, settings] = await Promise.all([getMe(), loadReleases(filters), getProjectOptions(), getOrganizationSettings()]);
  if (!page.ok) {
    return (
      <>
        <LiveRegion scope="releases" projectId={filters.projectId} snapshot={null} />
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <ApiErrorState error={page.error} />
      </>
    );
  }
  const role = getActiveRole(me);
  const owner = role !== undefined && isOwner(role);
  const { items, nextCursor } = page.data;
  const filtered = Boolean(filters.projectId || filters.status);
  const snapshot = {
    newest: !filters.cursor,
    items: items.map((item) => ({ id: item.id, tag: item.tag, finalTag: item.finalTag, project: item.project.name, status: item.status })),
  };
  const live = (
    <LiveRegion
      scope="releases"
      projectId={filters.projectId}
      snapshot={snapshot}
      resetKey={[filters.projectId, filters.status].map((v) => v ?? '').join('|')}
      resetMessage={items.length === 0 ? 'No releases match these filters.' : pageCountSentence(items.length, nextCursor !== null, 'release', 'releases')}
    />
  );
  const enabled = settings.ok ? settings.data.releasePolicy.enabled : true;
  const freezeActive = settings.ok ? settings.data.releasePolicy.freeze.active : false;

  if (items.length === 0 && !filtered && !filters.cursor) {
    return (
      <>
        {live}
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <LiveLine className="-mt-4 mb-4" />
        {enabled ? (
          <EmptyState
            title="No releases yet"
            description="A project’s first release is cut when every engineering task in it has merged. Projects that finished before releases existed can get one from their project page."
          />
        ) : (
          <EmptyState
            title="No releases yet"
            description={`Releases are turned off in the release policy, so projects finish when their pull requests merge.${owner ? '' : ' Only the owner can turn them on.'}`}
            action={
              owner ? (
                <Link href="/settings/release" className={`inline-block py-1 text-sm ${LINK}`}>
                  Turn releases on
                </Link>
              ) : undefined
            }
          />
        )}
      </>
    );
  }

  const projectOptions: Option[] = projects.ok ? projects.data.items.map((project) => ({ id: project.id, label: project.name })) : [];
  if (filters.projectId && !projectOptions.some((option) => option.id === filters.projectId)) {
    projectOptions.unshift({ id: filters.projectId, label: items[0]?.project.name ?? 'Selected project' });
  }

  return (
    <>
      {live}
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <div className="grid gap-4">
        <LiveLine className="-mt-4" />
        <ReleaseFilters projects={projectOptions} filters={filters} />
        <Card>
          <CardContent className="grid gap-4 pt-5">
            {items.length > 0 ? (
              <ReleaseTable items={items} freezeActive={freezeActive} />
            ) : filters.cursor ? (
              <EmptyState title="No older releases" description="You’ve reached the newest release." />
            ) : (
              <p className="text-sm text-muted-foreground">
                No releases match these filters.{' '}
                <Link href="/releases" className={LINK}>
                  Clear filters
                </Link>
              </p>
            )}
            <nav aria-label="Release pages" className="flex gap-2 empty:hidden">
              {filters.cursor ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={releasesHref({ ...filters, cursor: undefined })}>Newest releases</Link>
                </Button>
              ) : null}
              {nextCursor ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={releasesHref({ ...filters, cursor: nextCursor })}>Older releases</Link>
                </Button>
              ) : null}
            </nav>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
