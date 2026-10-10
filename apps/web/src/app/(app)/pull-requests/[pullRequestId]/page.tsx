import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { ChecksSection } from '@/components/repositories/checks';
import { FilesChanged } from '@/components/repositories/files-changed';
import { LINK, OpenOnGitHub, PullRequestStatusBadge } from '@/components/repositories/parts';
import { AgentSummary, MergeStateSection, newerAttempt, PullRequestAbout } from '@/components/repositories/pull-request-view';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getPullRequest } from '@/lib/data/repositories';
import { formatDateTime } from '@/lib/format';
import { canManage, getActiveRole } from '@/lib/permissions';
import { taskAnchorId } from '@/lib/projects/format';
import { getMe } from '@/lib/session';

type Props = { params: Promise<{ pullRequestId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const id = z.uuid().safeParse((await params).pullRequestId);
  const pr = id.success ? await getPullRequest(id.data) : null;
  return { title: pr?.ok ? `#${pr.data.number} ${pr.data.title}` : 'Pull request' };
}

/**
 * One pull request (Phase 4 ux §5): merge state first, then facts, checks by commit, files changed, and the agent's
 * own account last. Read-only for every role, log downloads included.
 */
export default async function PullRequestPage({ params }: Props) {
  const id = z.uuid().safeParse((await params).pullRequestId);
  if (!id.success) notFound();
  const [me, result] = await Promise.all([getMe(), getPullRequest(id.data)]);
  if (!result.ok) {
    if (result.error.code === 'NOT_FOUND') notFound();
    return (
      <>
        <LiveRegion scope="pullRequest" pullRequestId={id.data} taskIds={[]} snapshot={null} />
        <ApiErrorState as="h1" error={result.error} />
      </>
    );
  }
  const pr = result.data;
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const taskIds = [pr.task.id, ...pr.dependencies.map((dependency) => dependency.id)];
  const snapshot = {
    mergeState: pr.mergeState,
    checks: pr.checkRuns.map((run) => ({ id: run.id, step: run.step, status: run.status, headSha: run.headSha })),
    newestAttempt: newerAttempt(pr)?.number ?? null,
  };

  return (
    <>
      <LiveRegion scope="pullRequest" pullRequestId={pr.id} taskIds={taskIds} snapshot={snapshot} />
      <PageHeader
        wrapTitle
        title={pr.title}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <PullRequestStatusBadge status={pr.status} />
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">#{pr.number}</span>
            <span aria-hidden="true">·</span>
            <span className="[overflow-wrap:anywhere]">
              in{' '}
              <Link href={`/repositories/${pr.repository.id}`} className={`font-mono ${LINK}`}>
                {pr.repository.name}
              </Link>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Opened <time dateTime={pr.createdAt}>{formatDateTime(pr.createdAt)}</time>
            </span>
          </span>
        }
        actions={<OpenOnGitHub provider={pr.repository.provider} url={pr.externalUrl} label={`Open pull request #${pr.number} on GitHub`} className="w-full sm:w-auto" />}
      />
      <div className="grid min-w-0 gap-8">
        <LiveLine className="-mt-6" />
        <MergeStateSection pr={pr} manage={manage} />
        <PullRequestAbout pr={pr} />
        <ChecksSection checkRuns={pr.checkRuns} pullRequestId={pr.id} prStatus={pr.status} running={pr.status === 'open' && pr.task.status === 'running'} />
        <section aria-labelledby="files-heading" className="grid min-w-0 gap-3">
          <h2 id="files-heading" className="text-lg font-semibold">
            Files changed ({pr.diffStats.length})
          </h2>
          <FilesChanged stats={pr.diffStats} />
        </section>
        <AgentSummary pr={pr} />
        <p className="flex flex-wrap gap-x-4 text-sm">
          <Link href={`/repositories/${pr.repository.id}`} className={LINK}>
            Back to {pr.repository.name}
          </Link>
          <Link href={`/projects/${pr.project.id}#${taskAnchorId(pr.task.id)}`} className={LINK}>
            View the task on the project page
          </Link>
        </p>
      </div>
    </>
  );
}
