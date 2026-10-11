import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';
import { Button, Card, CardContent } from '@aico/ui';
import { ConnectionBanner } from '@/components/github/connection-banner';
import { LinkRepositoryDialog } from '@/components/github/link-repository-dialog';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { RepositoryTable } from '@/components/repositories/repository-table';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { getGitHubConnection } from '@/lib/data/github';
import { loadRepositories } from '@/lib/data/repositories';
import { type ConnectionState, connectionState, connectionUsable, INTEGRATIONS_PATH } from '@/lib/github/format';
import { canManage, getActiveRole } from '@/lib/permissions';
import type { RepositoryRowSnapshot } from '@/lib/repositories/announce';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Repositories' };

const TITLE = 'Repositories';
const DESCRIPTION = 'One repository per project. Agents’ changes reach its target branch only through pull requests whose checks passed.';

type Props = { searchParams: Promise<{ cursor?: string }> };

/** The header action (GitHub ux §3.2): Link (connected and working), Connect (not connected), none otherwise. */
function HeaderAction({ state, manage }: { state: ConnectionState | null; manage: boolean }) {
  if (!manage || !state) return null;
  if (connectionUsable(state)) return <LinkRepositoryDialog ownerLogin={state.connection.ownerLogin} />;
  if (state.kind === 'none') {
    return (
      <Button variant="outline" asChild className="w-full sm:w-auto">
        <Link href={INTEGRATIONS_PATH}>Connect GitHub</Link>
      </Button>
    );
  }
  return null;
}

/** The empty state by role and connection (§3.5). */
function Empty({ state, manage }: { state: ConnectionState | null; manage: boolean }) {
  if (!manage) {
    return (
      <EmptyState
        title="No repositories yet"
        description="A repository is created when a project’s first engineering task starts, or an owner or admin links an existing GitHub repository."
      />
    );
  }
  const approvals = (variant: 'primary' | 'outline') => (
    <Button asChild variant={variant}>
      <Link href="/approvals">Go to Approvals</Link>
    </Button>
  );
  if (!state || state.kind === 'none') {
    return (
      <EmptyState
        title="No repositories yet"
        description="AI Company creates a project’s repository on its worker’s machine when the first engineering task starts, after you approve the technical plan. Connect GitHub to keep repositories in your GitHub account or to link one you already have."
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {approvals('primary')}
            {state ? (
              <Button asChild variant="outline">
                <Link href={INTEGRATIONS_PATH}>Connect GitHub</Link>
              </Button>
            ) : null}
          </div>
        }
      />
    );
  }
  const login = state.connection.ownerLogin;
  const description = `Link an existing GitHub repository to a project, or let AI Company create one under ${login}: a project’s repository is created when its first engineering task starts, after you approve its technical plan.`;
  return (
    <EmptyState
      title="No repositories yet"
      description={description}
      action={
        <div className="flex flex-wrap justify-center gap-2">
          {connectionUsable(state) ? <LinkRepositoryDialog ownerLogin={login} triggerClassName="w-auto" /> : null}
          {approvals(connectionUsable(state) ? 'outline' : 'primary')}
        </div>
      }
    />
  );
}

/**
 * Every project's repository, newest first (Phase 4 ux §3; GitHub ux §3), refreshed live on repository and pull request
 * changes. The connection is read in parallel; when that read fails the page still renders without its action and banner.
 */
export default async function RepositoriesPage({ searchParams }: Props) {
  const cursor = z.uuid().safeParse((await searchParams).cursor);
  const [me, page, connection] = await Promise.all([getMe(), loadRepositories(cursor.success ? cursor.data : undefined), getGitHubConnection()]);
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const state = connection.ok ? connectionState(connection.data, new Date()) : null;
  const actions = <HeaderAction state={state} manage={manage} />;
  if (!page.ok) {
    return (
      <>
        <LiveRegion scope="repositories" snapshot={null} />
        <PageHeader title={TITLE} description={DESCRIPTION} actions={actions} />
        <ApiErrorState error={page.error} />
      </>
    );
  }
  const items = page.data.items;
  const snapshot = {
    newest: !cursor.success,
    items: items.map(
      (item): RepositoryRowSnapshot => ({
        id: item.id,
        project: item.project.name,
        status: item.status,
        name: item.name,
        origin: item.origin,
        targetBranch: item.targetBranch,
        pendingTargetBranch: item.pendingTargetBranch,
        failureDetail: item.failureDetail,
        incompatibleReason: item.incompatibleReason,
        githubOwner: item.githubOwner,
        retargetFailureDetail: item.retargetFailureDetail,
      }),
    ),
  };
  const banner = state ? <ConnectionBanner state={state} manage={manage} /> : null;

  if (items.length === 0 && !cursor.success) {
    // The empty state carries "Link repository…" when linking is possible, so the header doesn't repeat it.
    const emptyOffersLink = manage && state !== null && connectionUsable(state);
    return (
      <>
        <LiveRegion scope="repositories" snapshot={snapshot} />
        <PageHeader title={TITLE} description={DESCRIPTION} actions={emptyOffersLink ? undefined : actions} />
        <div className="grid gap-4">
          <LiveLine className="-mt-4" />
          {banner}
          <Empty state={state} manage={manage} />
        </div>
      </>
    );
  }

  return (
    <>
      <LiveRegion scope="repositories" snapshot={snapshot} resetKey={cursor.success ? cursor.data : ''} />
      <PageHeader title={TITLE} description={DESCRIPTION} actions={actions} />
      <div className="grid gap-4">
        <LiveLine className="-mt-4" />
        {banner}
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
