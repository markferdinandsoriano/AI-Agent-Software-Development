import Link from 'next/link';
import { type ConnectionState, connectionUsable, INTEGRATIONS_GITHUB_HREF, INTEGRATIONS_PATH } from '@/lib/github/format';
import { LinkRepositoryDialog } from './link-repository-dialog';

const LINK = 'inline-block py-1 underline underline-offset-4';

/**
 * The project page's Repository section (GitHub ux §9): Owners and Admins only, while the project is linkable, placed
 * before the technical-plan card so linking is seen before the approval that starts coding.
 */
export function ProjectRepositorySection({ project, connection }: { project: { id: string; name: string; status: string }; connection: ConnectionState | null }) {
  let body;
  if (connection && connectionUsable(connection)) {
    body = (
      <>
        <p className="max-w-prose text-sm [overflow-wrap:anywhere]">
          No repository yet. AI Company creates one under {connection.connection.ownerLogin} on GitHub when the first engineering task starts. Until then, you can link an
          existing GitHub repository instead.
        </p>
        <div>
          <LinkRepositoryDialog ownerLogin={connection.connection.ownerLogin} fixedProject={project} triggerLabel="Link a GitHub repository…" triggerVariant="outline" />
        </div>
      </>
    );
  } else if (!connection || connection.kind === 'none') {
    body = (
      <p className="max-w-prose text-sm">
        No repository yet. AI Company creates one on its worker’s machine when the first engineering task starts. To use an existing GitHub repository, connect GitHub first.{' '}
        <Link href={INTEGRATIONS_PATH} className={LINK}>
          Connect GitHub
        </Link>
      </p>
    );
  } else {
    body = (
      <p className="max-w-prose text-sm [overflow-wrap:anywhere]">
        No repository yet. AI Company creates one under {connection.connection.ownerLogin} on GitHub when the first engineering task starts. To link an existing GitHub
        repository, fix the GitHub connection first.{' '}
        <Link href={INTEGRATIONS_GITHUB_HREF} className={LINK}>
          Fix the connection
        </Link>
      </p>
    );
  }
  return (
    <section aria-labelledby="project-repository-heading" className="grid gap-2 rounded-lg border border-border bg-card p-4">
      <h2 id="project-repository-heading" className="text-lg font-semibold">
        Repository
      </h2>
      {body}
    </section>
  );
}
