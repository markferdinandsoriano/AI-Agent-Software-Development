import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { z } from 'zod';
import type { RepositoryDetail } from '@aico/shared';
import { Button, Card, CardContent, Skeleton } from '@aico/ui';
import { HashFocus } from '@/components/artifacts/anchor';
import { GitHubBranchesSection } from '@/components/github/github-branches';
import { RepositoryStatusNotes } from '@/components/github/repository-status';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { LINK, MONO, OpenOnGitHub, ProviderBadge, RepositoryStatusBadge, Sha } from '@/components/repositories/parts';
import { BranchList, PullRequestTable } from '@/components/repositories/pull-request-table';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getGitHubConnection } from '@/lib/data/github';
import { getRepository } from '@/lib/data/repositories';
import { formatDateTime } from '@/lib/format';
import { type ConnectionState, connectionState, connectionUsable } from '@/lib/github/format';
import { canManage, getActiveRole } from '@/lib/permissions';
import { originSentence, originWord } from '@/lib/repositories/format';
import { getMe } from '@/lib/session';

type Props = { params: Promise<{ repositoryId: string }>; searchParams: Promise<{ cursor?: string }> };

async function read(props: Props) {
  const id = z.uuid().safeParse((await props.params).repositoryId);
  const cursor = z.uuid().safeParse((await props.searchParams).cursor);
  if (!id.success) return null;
  return { id: id.data, cursor: cursor.success ? cursor.data : undefined, result: await getRepository(id.data, cursor.success ? cursor.data : undefined) };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const loaded = await read(props);
  return { title: loaded?.result.ok ? loaded.result.data.name : 'Repository' };
}

/** About (GitHub ux §6.3): the target first, then the default branch, the target head, origin, checks and merges. */
function About({ repository }: { repository: RepositoryDetail }) {
  const linked = repository.origin === 'linked';
  const target = repository.targetBranch;
  const pending = targetPendingProtection(repository);
  const origin = originSentence(repository.origin, repository.templateVersion);
  return (
    <section aria-label="About this repository">
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Target branch</dt>
        <dd className="grid gap-0.5">
          <span className="[overflow-wrap:anywhere]">
            <span className={MONO}>{target}</span>
            {repository.pendingTargetBranch ? (
              <>
                , switching to <span className={MONO}>{repository.pendingTargetBranch}</span>
              </>
            ) : null}
          </span>
          <span className="text-xs text-muted-foreground">
            {pending
              ? 'Agents will branch from it, open pull requests against it and merge into it once the repository passes its check. AI Company protects it then; it isn’t protected yet.'
              : 'Agents branch from it, open pull requests against it and merge into it. Protected by AI Company.'}
          </span>
        </dd>
        {repository.provider === 'github' ? (
          <>
            <dt className="text-muted-foreground">Default branch</dt>
            <dd className="grid gap-0.5">
              <span className={MONO}>{repository.defaultBranch}</span>
              <span className="text-xs text-muted-foreground">{repository.defaultBranch === target ? 'Also the target branch.' : 'GitHub’s default branch. Agents don’t use it.'}</span>
            </dd>
          </>
        ) : null}
        {repository.mainSha ? (
          <>
            <dt className="text-muted-foreground">Target branch is at</dt>
            <dd>
              <Sha sha={repository.mainSha} />
            </dd>
          </>
        ) : null}
        {origin ? (
          <>
            <dt className="text-muted-foreground">Origin</dt>
            <dd className="max-w-prose">{origin}</dd>
          </>
        ) : null}
        {repository.origin === 'created' && repository.templateVersion !== null ? (
          <>
            <dt className="text-muted-foreground">Template</dt>
            <dd className="grid gap-0.5">
              <span>Version {repository.templateVersion}</span>
              <span className="text-xs text-muted-foreground">The starting code every project gets: an API, a web app and tests.</span>
            </dd>
          </>
        ) : null}
        {linked ? (
          <>
            <dt className="text-muted-foreground">Checks</dt>
            <dd className="max-w-prose">
              {repository.checkCapabilities ? (
                <>
                  Install, build and test run on every change. Lint {repository.checkCapabilities.lint ? 'runs' : <>is skipped: the repository has no <code className="font-mono text-xs">lint</code> script</>}.
                  Smoke tests aren’t used for linked repositories.
                </>
              ) : (
                <>
                  Install, build, test and, when the repository has a <code className="font-mono text-xs">lint</code> script, lint run on every change.
                </>
              )}
            </dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">How changes merge</dt>
        <dd className="max-w-prose [overflow-wrap:anywhere]">
          Agents work on their own branches. A pull request merges into <span className={MONO}>{target}</span> automatically after its quality gate passes and the tasks it
          depends on have merged. Merges happen one at a time.
        </dd>
        {linked ? (
          <>
            <dt className="text-muted-foreground">Releases</dt>
            <dd>Not available for linked repositories yet.</dd>
          </>
        ) : null}
        {repository.provider === 'local' ? (
          <>
            <dt className="text-muted-foreground">GitHub branches</dt>
            <dd>Branch management is available for GitHub repositories only.</dd>
          </>
        ) : null}
      </dl>
    </section>
  );
}

/**
 * A linked repository's target is protected only once its check passes (QA D3): while it is being checked, or after the
 * check failed, nothing protects it yet. (A target switch keeps the old, protected target meanwhile.)
 */
function targetPendingProtection(repository: RepositoryDetail): boolean {
  return repository.origin === 'linked' && (repository.status === 'failed' || (repository.status === 'provisioning' && !repository.pendingTargetBranch));
}

/** The one "Set as agent base" availability line (GitHub ux §6.5, first match), or null when rows carry the action. */
function unavailableLine(repository: RepositoryDetail, connection: ConnectionState | null): string | null {
  const reason = repository.targetChangeBlockedReason;
  if (repository.status === 'provisioning' || reason === 'updating') {
    return repository.pendingTargetBranch
      ? `Set as agent base: not available while the repository is switching to ${repository.pendingTargetBranch}.`
      : 'Set as agent base: not available while the repository is being checked.';
  }
  if (repository.status === 'failed' || reason === 'link_failed') return 'Set as agent base: not available until the repository passes its check.';
  if (repository.pullRequestCounts.open > 0 || reason === 'open_pull_request') {
    return `Set as agent base: not available while an agent pull request is open (${repository.pullRequestCounts.open || 1}). It becomes available when they merge or close.`;
  }
  if (reason === 'run_in_progress') return 'Set as agent base: not available while an engineering task is running.';
  if (!ownerConnected(repository, connection)) return `Set as agent base: not available until GitHub is connected for ${repository.githubOwner ?? 'its GitHub owner'}.`;
  return null;
}

/** A usable connection for this repository's GitHub owner (an unreadable connection doesn't hide actions: the API decides). */
function ownerConnected(repository: RepositoryDetail, connection: ConnectionState | null): boolean {
  if (!connection) return true;
  if (connection.kind === 'none' || !connectionUsable(connection)) return false;
  return !repository.githubOwner || connection.connection.ownerLogin.toLowerCase() === repository.githubOwner.toLowerCase();
}

function emptyPullRequests(status: string, origin: string): string {
  const linked = origin === 'linked';
  if (status === 'provisioning') return linked ? 'No pull requests yet. The repository is being checked.' : 'No pull requests yet. The repository is still being set up.';
  if (status === 'failed') return linked ? 'No pull requests: the repository didn’t pass its check.' : 'No pull requests: the repository couldn’t be set up.';
  return 'No pull requests yet. A pull request opens when an engineering agent finishes a change and its checks run.';
}

/**
 * One repository (Phase 4 ux §4; GitHub ux §6): status notes, about, pull requests, agent branches and, for GitHub
 * repositories, the GitHub branches section (read in the browser, so the page never waits for GitHub). Refreshed live for
 * this repository only.
 */
export default async function RepositoryPage(props: Props) {
  const loaded = await read(props);
  if (!loaded) notFound();
  const { id, cursor, result } = loaded;
  const [me, connectionResult] = await Promise.all([getMe(), getGitHubConnection()]);
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const connection = connectionResult.ok ? connectionState(connectionResult.data, new Date()) : null;
  if (!result.ok) {
    if (result.error.code === 'NOT_FOUND') notFound();
    return (
      <>
        <LiveRegion scope="repository" repositoryId={id} snapshot={null} />
        <ApiErrorState as="h1" error={result.error} />
      </>
    );
  }
  const repository = result.data;
  const snapshot = {
    status: repository.status,
    name: repository.name,
    origin: repository.origin,
    targetBranch: repository.targetBranch,
    pendingTargetBranch: repository.pendingTargetBranch,
    failureDetail: repository.failureDetail,
    incompatibleReason: repository.incompatibleReason,
    githubOwner: repository.githubOwner,
    retargetFailureDetail: repository.retargetFailureDetail,
    pullRequests: cursor ? [] : repository.pullRequests.map((pr) => ({ id: pr.id, number: pr.number, title: pr.title, status: pr.status })),
  };
  const total = repository.pullRequestCounts.open + repository.pullRequestCounts.merged + repository.pullRequestCounts.closed;
  const page = (next?: string) => (next ? `/repositories/${repository.id}?cursor=${encodeURIComponent(next)}` : `/repositories/${repository.id}`);

  return (
    <>
      <LiveRegion scope="repository" repositoryId={repository.id} snapshot={snapshot} resetKey={cursor ?? ''} />
      <HashFocus />
      <PageHeader
        wrapTitle
        monoTitle
        title={repository.name}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <ProviderBadge provider={repository.provider} />
            <span aria-hidden="true">·</span>
            <RepositoryStatusBadge status={repository.status} origin={repository.origin} pendingTargetBranch={repository.pendingTargetBranch} />
            <span aria-hidden="true">·</span>
            <span>{originWord(repository.origin)}</span>
            <span aria-hidden="true">·</span>
            <span>
              Project:{' '}
              <Link href={`/projects/${repository.project.id}`} className={LINK}>
                {repository.project.name}
              </Link>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {repository.origin === 'linked' ? 'Linked' : 'Created'} <time dateTime={repository.createdAt}>{formatDateTime(repository.createdAt)}</time>
            </span>
          </span>
        }
        actions={
          <OpenOnGitHub provider={repository.provider} url={repository.externalUrl} subject={repository.name} className="w-full sm:w-auto" />
        }
      />
      <div className="grid min-w-0 gap-6">
        <LiveLine className="-mt-4" />
        <RepositoryStatusNotes repository={repository} manage={manage} connection={connection} />
        <About repository={repository} />
        <section aria-labelledby="pull-requests-heading" className="grid gap-3">
          <h2 id="pull-requests-heading" className="text-lg font-semibold">
            Pull requests ({total})
          </h2>
          <Card>
            <CardContent className="grid gap-4 pt-5">
              {repository.pullRequests.length > 0 ? (
                <PullRequestTable items={repository.pullRequests} />
              ) : (
                <p className="text-sm text-muted-foreground">{cursor ? 'No older pull requests.' : emptyPullRequests(repository.status, repository.origin)}</p>
              )}
              {cursor || repository.nextCursor ? (
                <>
                  <p role="status" className="sr-only">
                    {cursor ? 'Showing older pull requests' : 'Showing the newest pull requests'}
                  </p>
                  <nav aria-label="Pull request pages" className="flex gap-2">
                    {cursor ? (
                      <Button asChild variant="outline" size="sm">
                        <Link href={page()}>Newest pull requests</Link>
                      </Button>
                    ) : null}
                    {repository.nextCursor ? (
                      <Button asChild variant="outline" size="sm">
                        <Link href={page(repository.nextCursor)}>Older pull requests</Link>
                      </Button>
                    ) : null}
                  </nav>
                </>
              ) : null}
            </CardContent>
          </Card>
        </section>
        <section aria-labelledby="branches-heading" className="grid gap-3">
          <h2 id="branches-heading" className="text-lg font-semibold">
            Agent branches ({repository.branches.length + 1})
          </h2>
          <p className="text-sm text-muted-foreground">Branches agents pushed for their pull requests, plus the target branch they merge into.</p>
          <BranchList targetBranch={repository.targetBranch} branches={repository.branches} partial={Boolean(cursor || repository.nextCursor)} />
        </section>
        {repository.provider === 'github' ? (
          <Suspense fallback={<Skeleton className="h-40" />}>
            <GitHubBranchesSection
              repositoryId={repository.id}
              repositoryName={repository.name}
              targetBranch={repository.targetBranch}
              targetProtected={!targetPendingProtection(repository)}
              githubOwner={repository.githubOwner}
              manage={manage}
              unavailableLine={unavailableLine(repository, connection)}
              canCreate={repository.status !== 'provisioning' && ownerConnected(repository, connection)}
            />
          </Suspense>
        ) : null}
        <Link href="/repositories" className="w-fit py-1 text-sm underline underline-offset-4">
          Back to repositories
        </Link>
      </div>
    </>
  );
}
