import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';
import { Button, Card, CardContent } from '@aico/ui';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { RepositoryTable } from '@/components/repositories/repository-table';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { loadRepositories } from '@/lib/data/repositories';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Repositories' };

const TITLE = 'Repositories';
const DESCRIPTION = 'One repository per project. Agents’ changes reach main only through pull requests whose install, build and test checks passed.';

type Props = { searchParams: Promise<{ cursor?: string }> };

/** Every project's repository, newest first (Phase 4 ux §3), refreshed live on repository and pull request changes. */
export default async function RepositoriesPage({ searchParams }: Props) {
  const cursor = z.uuid().safeParse((await searchParams).cursor);
  const [me, page] = await Promise.all([getMe(), loadRepositories(cursor.success ? cursor.data : undefined)]);
  if (!page.ok) {
    return (
      <>
        <LiveRegion scope="repositories" snapshot={null} />
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <ApiErrorState error={page.error} />
      </>
    );
  }
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const items = page.data.items;
  const snapshot = { newest: !cursor.success, items: items.map((item) => ({ id: item.id, project: item.project.name, status: item.status })) };

  if (items.length === 0 && !cursor.success) {
    return (
      <>
        <LiveRegion scope="repositories" snapshot={snapshot} />
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <LiveLine className="-mt-4 mb-4" />
        <EmptyState
          title="No repositories yet"
          description={
            manage
              ? 'A repository is created when a project’s first frontend or backend task starts. That happens after you approve the project’s technical plan.'
              : 'A repository is created when a project’s first frontend or backend task starts.'
          }
          action={
            manage ? (
              <Button asChild>
                <Link href="/approvals">Go to Approvals</Link>
              </Button>
            ) : undefined
          }
        />
      </>
    );
  }

  return (
    <>
      <LiveRegion scope="repositories" snapshot={snapshot} resetKey={cursor.success ? cursor.data : ''} />
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <div className="grid gap-4">
        <LiveLine className="-mt-4" />
        <Card>
          <CardContent className="grid gap-4 pt-5">
            {items.length > 0 ? <RepositoryTable items={items} /> : <EmptyState title="No older repositories" description="You’ve reached the first repository." />}
            <p role="status" className="sr-only">
              {cursor.success ? 'Showing older repositories' : 'Showing the newest repositories'}
            </p>
            <nav aria-label="Repository pages" className="flex gap-2 empty:hidden">
              {cursor.success ? (
                <Button asChild variant="outline" size="sm">
                  <Link href="/repositories">Newest repositories</Link>
                </Button>
              ) : null}
              {page.data.nextCursor ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={`/repositories?cursor=${encodeURIComponent(page.data.nextCursor)}`}>Older repositories</Link>
                </Button>
              ) : null}
            </nav>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
