import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';
import { projectListResponseSchema } from '@aico/shared';
import { Button, Card, CardContent, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { ProjectStatusBadge } from '@/components/projects/status-badges';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { apiGet } from '@/lib/api/client';
import { formatDateTime } from '@/lib/format';
import { canManage, getActiveRole } from '@/lib/permissions';
import { formatTokens } from '@/lib/projects/format';
import { apiEquivalentText } from '@/lib/usage/format';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Projects' };

const TITLE = 'Projects';
const DESCRIPTION = 'Briefs you’ve submitted and what the AI organization did with them.';

function NewProjectButton() {
  return (
    <Button asChild>
      <Link href="/projects/new">New project</Link>
    </Button>
  );
}

/** A snapshot, newest first; it does not poll (the project page is the live view). */
export default async function ProjectsPage({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  const cursor = z.uuid().safeParse((await searchParams).cursor);
  const query = new URLSearchParams({ limit: '25', ...(cursor.success ? { cursor: cursor.data } : {}) });
  const [me, page] = await Promise.all([getMe(), apiGet(`/api/v1/projects?${query.toString()}`, projectListResponseSchema)]);
  if (!page.ok) {
    return (
      <>
        <PageHeader title={TITLE} />
        <ApiErrorState error={page.error} />
      </>
    );
  }
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const items = page.data.items;

  return (
    <>
      <PageHeader title={TITLE} description={DESCRIPTION} actions={manage ? <NewProjectButton /> : null} />
      <Card>
        <CardContent className="grid gap-4 pt-5">
          {items.length === 0 ? (
            cursor.success ? (
              <EmptyState title="No older projects" description="You’ve reached the first project." />
            ) : manage ? (
              <EmptyState
                title="No projects yet"
                description="Submit a brief and the CEO agent plans the work for your planning agents. You’ll see each project’s token usage here."
                action={<NewProjectButton />}
              />
            ) : (
              <EmptyState title="No projects yet" description="When an owner or admin submits a brief, the project and its results appear here." />
            )
          ) : (
            <Table containerLabel="Projects">
              <caption className="sr-only">Projects</caption>
              <TableHeader>
                <TableRow>
                  <TableHead>Project</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden sm:table-cell">Created</TableHead>
                  <TableHead className="text-right">Tokens</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">API-equivalent cost</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((project) => (
                  <TableRow key={project.id}>
                    <TableRowHeader className="min-w-40">
                      <Link href={`/projects/${project.id}`} className="inline-block py-1 font-medium underline-offset-4 [overflow-wrap:anywhere] hover:underline">
                        {project.name}
                      </Link>
                      <time dateTime={project.createdAt} className="block text-xs text-muted-foreground sm:hidden">
                        {formatDateTime(project.createdAt)}
                      </time>
                    </TableRowHeader>
                    <TableCell>
                      <ProjectStatusBadge status={project.status} />
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap text-muted-foreground sm:table-cell">
                      <time dateTime={project.createdAt}>{formatDateTime(project.createdAt)}</time>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatTokens(project.totalTokens)}</TableCell>
                    <TableCell className="hidden text-right tabular-nums text-muted-foreground sm:table-cell">
                      {apiEquivalentText(project.totalCostUsd, project.totalCostPartial)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p role="status" className="sr-only">
            {cursor.success ? 'Showing older projects' : 'Showing the newest projects'}
          </p>
          <nav aria-label="Project pages" className="flex gap-2 empty:hidden">
            {cursor.success ? (
              <Button asChild variant="outline" size="sm">
                <Link href="/projects">Newest projects</Link>
              </Button>
            ) : null}
            {page.data.nextCursor ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/projects?cursor=${encodeURIComponent(page.data.nextCursor)}`}>Older projects</Link>
              </Button>
            ) : null}
          </nav>
        </CardContent>
      </Card>
    </>
  );
}
