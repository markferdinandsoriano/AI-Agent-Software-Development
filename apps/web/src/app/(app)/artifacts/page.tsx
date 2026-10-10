import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';
import { ARTIFACT_KINDS } from '@aico/shared';
import { Button, Card, CardContent } from '@aico/ui';
import { ArtifactFilters } from '@/components/artifacts/artifact-filters';
import { ArtifactTable } from '@/components/artifacts/artifact-table';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { pageCountSentence } from '@/lib/artifacts/format';
import { loadArtifacts } from '@/lib/data/artifacts';
import { getProjectOptions } from '@/lib/data/live-pages';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';
import type { Option } from '@/lib/tasks/agent-options';

export const metadata: Metadata = { title: 'Artifacts' };

const TITLE = 'Artifacts';
const DESCRIPTION =
  'Documents written by your agents: requirements, backlogs, technical plans, test plans, design specs and summaries of code changes. Each one is a fixed version you can read and download.';
const LINK = 'underline underline-offset-4';

type Props = { searchParams: Promise<{ projectId?: string; kind?: string; cursor?: string }> };

/** The artifact list (ux spec §3): newest first, the latest version per task, refreshed live on `artifact.created`. */
export default async function ArtifactsPage({ searchParams }: Props) {
  const params = await searchParams;
  const projectId = z.uuid().safeParse(params.projectId);
  const kind = z.enum(ARTIFACT_KINDS).safeParse(params.kind);
  const cursor = z.uuid().safeParse(params.cursor);
  const filters = {
    projectId: projectId.success ? projectId.data : undefined,
    kind: kind.success ? kind.data : undefined,
    cursor: cursor.success ? cursor.data : undefined,
  };
  const [me, page, projects] = await Promise.all([getMe(), loadArtifacts(filters), getProjectOptions()]);
  if (!page.ok) {
    return (
      <>
        <LiveRegion scope="artifacts" snapshot={null} />
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <ApiErrorState error={page.error} />
      </>
    );
  }
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const items = page.data.items;
  const filtered = Boolean(filters.projectId || filters.kind);
  const snapshot = { newest: !filters.cursor, items: items.map((item) => ({ id: item.id, kind: item.kind, title: item.title })) };
  // A filter change replaces the rows on purpose: announce the result, not "new artifacts".
  const reset = {
    resetKey: `${filters.projectId ?? ''}|${filters.kind ?? ''}`,
    resetMessage:
      items.length === 0 ? 'No artifacts match these filters.' : pageCountSentence(items.length, page.data.nextCursor !== null, 'artifact', 'artifacts'),
  };

  if (items.length === 0 && !filtered && !filters.cursor) {
    return (
      <>
        <LiveRegion scope="artifacts" snapshot={snapshot} {...reset} />
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <LiveLine className="-mt-4 mb-4" />
        <EmptyState
          title="No artifacts yet"
          description={
            manage
              ? 'Artifacts appear when agents finish their work: planning documents first, then design specs and code-change summaries. Start a project and approve its plans to begin.'
              : 'Artifacts appear when agents finish their work on a project.'
          }
          action={
            manage ? (
              <Button asChild>
                <Link href="/projects/new">New project</Link>
              </Button>
            ) : undefined
          }
        />
      </>
    );
  }

  const projectOptions: Option[] = projects.ok ? projects.data.items.map((project) => ({ id: project.id, label: project.name })) : [];
  if (filters.projectId && !projectOptions.some((option) => option.id === filters.projectId)) {
    projectOptions.unshift({ id: filters.projectId, label: items[0]?.project.name ?? 'Selected project' });
  }
  const query = (next: { cursor?: string }) => {
    const search = new URLSearchParams();
    if (filters.projectId) search.set('projectId', filters.projectId);
    if (filters.kind) search.set('kind', filters.kind);
    if (next.cursor) search.set('cursor', next.cursor);
    const text = search.toString();
    return text ? `/artifacts?${text}` : '/artifacts';
  };

  return (
    <>
      <LiveRegion scope="artifacts" snapshot={snapshot} {...reset} />
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <div className="grid gap-4">
        <LiveLine className="-mt-4" />
        <ArtifactFilters projects={projectOptions} projectId={filters.projectId ?? ''} kind={filters.kind ?? ''} />
        <Card>
          <CardContent className="grid gap-4 pt-5">
            {items.length > 0 ? (
              <ArtifactTable items={items} />
            ) : filters.cursor ? (
              <EmptyState title="No older artifacts" description="You’ve reached the first artifact." />
            ) : (
              <div className="grid gap-2 text-sm text-muted-foreground">
                <p>
                  No artifacts match these filters.{' '}
                  <Link href="/artifacts" className={LINK}>
                    Clear filters
                  </Link>
                </p>
                {filters.projectId ? (
                  <p>
                    Projects planned before documents were saved as artifacts keep their outputs on the project page.{' '}
                    <Link href={`/projects/${filters.projectId}`} className={LINK}>
                      Open the project
                    </Link>
                  </p>
                ) : null}
              </div>
            )}
            <p role="status" className="sr-only">
              {filters.cursor ? 'Showing older artifacts' : 'Showing the newest artifacts'}
            </p>
            <nav aria-label="Artifact pages" className="flex gap-2 empty:hidden">
              {filters.cursor ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={query({})}>Newest artifacts</Link>
                </Button>
              ) : null}
              {page.data.nextCursor ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={query({ cursor: page.data.nextCursor })}>Older artifacts</Link>
                </Button>
              ) : null}
            </nav>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
