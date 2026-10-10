import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import type { RepositoryDetail } from '@aico/shared';
import { Alert, Button, Card, CardContent } from '@aico/ui';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { LINK, OpenOnGitHub, ProviderBadge, RepositoryStatusBadge, Sha } from '@/components/repositories/parts';
import { BranchList, PullRequestTable } from '@/components/repositories/pull-request-table';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getRepository } from '@/lib/data/repositories';
import { formatDateTime } from '@/lib/format';
import { taskAnchorId } from '@/lib/projects/format';
import { repositoryFailureText } from '@/lib/repositories/format';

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

function StatusNote({ repository }: { repository: RepositoryDetail }) {
  if (repository.status === 'provisioning') {
    return (
      <Alert variant="info" role="note" title="Setting up the repository">
        The first engineering task of this project is creating the repository from the project template. Pull requests appear here once agents finish
        their changes.
      </Alert>
    );
  }
  if (repository.status !== 'failed') return null;
  const projectHref = `/projects/${repository.project.id}`;
  return (
    <Alert variant="warning" role="note" title="The repository couldn’t be set up" className="[overflow-wrap:anywhere]">
      {repositoryFailureText(repository.failureDetail)} No code was written. The task that tried to create it shows the details.{' '}
      {repository.provisioningTaskId ? (
        <Link href={`${projectHref}#${taskAnchorId(repository.provisioningTaskId)}`} className={LINK}>
          View the task
        </Link>
      ) : (
        <Link href={projectHref} className={LINK}>
          Open the project
        </Link>
      )}
    </Alert>
  );
}

function About({ repository }: { repository: RepositoryDetail }) {
  return (
    <section aria-label="About this repository">
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Default branch</dt>
        <dd className="font-mono text-xs">{repository.defaultBranch}</dd>
        {repository.mainSha ? (
          <>
            <dt className="text-muted-foreground">Main is at</dt>
            <dd>
              <Sha sha={repository.mainSha} />
            </dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Template</dt>
        <dd className="grid gap-0.5">
          <span>Version {repository.templateVersion}</span>
          <span className="text-xs text-muted-foreground">The starting code every project gets: an API, a web app and tests.</span>
        </dd>
        <dt className="text-muted-foreground">How changes merge</dt>
        <dd className="max-w-prose">
          Agents work on their own branches. A pull request merges into main automatically after its install, build and test checks pass and the tasks it
          depends on have merged. Merges happen one at a time.
        </dd>
      </dl>
    </section>
  );
}

function emptyPullRequests(status: string): string {
  if (status === 'provisioning') return 'No pull requests yet. The repository is still being set up.';
  if (status === 'failed') return 'No pull requests: the repository couldn’t be set up.';
  return 'No pull requests yet. A pull request opens when a frontend or backend agent finishes a change and its checks run.';
}

/** One repository (Phase 4 ux §4): about, pull requests and branches, refreshed live for this repository only. */
export default async function RepositoryPage(props: Props) {
  const loaded = await read(props);
  if (!loaded) notFound();
  const { id, cursor, result } = loaded;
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
    pullRequests: cursor ? [] : repository.pullRequests.map((pr) => ({ id: pr.id, number: pr.number, title: pr.title, status: pr.status })),
  };
  const total = repository.pullRequestCounts.open + repository.pullRequestCounts.merged + repository.pullRequestCounts.closed;
  const page = (next?: string) => (next ? `/repositories/${repository.id}?cursor=${encodeURIComponent(next)}` : `/repositories/${repository.id}`);

  return (
    <>
      <LiveRegion scope="repository" repositoryId={repository.id} snapshot={snapshot} resetKey={cursor ?? ''} />
      <PageHeader
        wrapTitle
        monoTitle
        title={repository.name}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <ProviderBadge provider={repository.provider} />
            <span aria-hidden="true">·</span>
            <RepositoryStatusBadge status={repository.status} />
            <span aria-hidden="true">·</span>
            <span>
              Project:{' '}
              <Link href={`/projects/${repository.project.id}`} className={LINK}>
                {repository.project.name}
              </Link>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Created <time dateTime={repository.createdAt}>{formatDateTime(repository.createdAt)}</time>
            </span>
          </span>
        }
        actions={
          <OpenOnGitHub provider={repository.provider} url={repository.externalUrl} label={`Open ${repository.name} on GitHub`} className="w-full sm:w-auto" />
        }
      />
      <div className="grid min-w-0 gap-6">
        <LiveLine className="-mt-4" />
        <StatusNote repository={repository} />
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
                <p className="text-sm text-muted-foreground">{cursor ? 'No older pull requests.' : emptyPullRequests(repository.status)}</p>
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
            Branches ({repository.branches.length + 1})
          </h2>
          <BranchList defaultBranch={repository.defaultBranch} branches={repository.branches} partial={Boolean(cursor || repository.nextCursor)} />
        </section>
        <Link href="/repositories" className="w-fit py-1 text-sm underline underline-offset-4">
          Back to repositories
        </Link>
      </div>
    </>
  );
}
