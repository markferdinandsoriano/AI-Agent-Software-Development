import Link from 'next/link';
import type { RepositoryDetail } from '@aico/shared';
import { Alert } from '@aico/ui';
import { formatDateTime } from '@/lib/format';
import { type ConnectionState, connectionShortReason, INTEGRATIONS_GITHUB_HREF, INTEGRATIONS_PATH } from '@/lib/github/format';
import { taskAnchorId } from '@/lib/projects/format';
import { repositoryFailureText, retargetFailureText } from '@/lib/repositories/format';
import { FocusRescue } from '@/components/forms/focus-rescue';
import { CheckAgainButton, RemoveLinkDialog, REPOSITORY_STATUS_ID } from './repository-actions';

const MONO = 'font-mono text-xs [overflow-wrap:anywhere]';
const LINK = 'inline-block py-1 underline underline-offset-4 [overflow-wrap:anywhere]';
const ACTIONS = 'mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap';

/** The connection's short reason for a repository under the connected owner; null otherwise. */
function connectionContext(repository: RepositoryDetail, connection: ConnectionState | null): string | null {
  if (!connection || connection.kind === 'none' || !repository.githubOwner) return null;
  if (connection.connection.ownerLogin.toLowerCase() !== repository.githubOwner.toLowerCase()) return null;
  return connectionShortReason(connection, formatDateTime);
}

const B = ({ name }: { name: string }) => <span className={MONO}>{name}</span>;

/**
 * The status note (GitHub ux §6.2): checking, switching, setting up, check failed, setup failed, then a failed retarget.
 * Its wrapper is the focus target after Check again and Set as agent base, so it is always rendered.
 */
function Note({ repository, manage, connection }: { repository: RepositoryDetail; manage: boolean; connection: ConnectionState | null }) {
  const target = repository.targetBranch;
  const project = repository.project.name;
  const linked = repository.origin === 'linked';
  const failureContext = {
    origin: repository.origin,
    target,
    githubOwner: repository.githubOwner,
    incompatibleReason: repository.incompatibleReason,
    connectionShort: connectionContext(repository, connection),
  };
  if (repository.status === 'provisioning' && repository.pendingTargetBranch) {
    const pending = repository.pendingTargetBranch;
    return (
      <Alert variant="info" role="note" title={`Switching the target branch to ${pending}`} className="[overflow-wrap:anywhere]">
        AI Company is protecting <B name={pending} />. Until it finishes, the target stays <B name={target} /> and new engineering runs wait. <B name={target} /> keeps its
        protection; remove it on GitHub if you no longer want it.
      </Alert>
    );
  }
  if (repository.status === 'provisioning' && linked) {
    return (
      <Alert variant="info" role="note" title="Checking the repository" className="[overflow-wrap:anywhere]">
        AI Company is checking that <B name={repository.name} /> is an npm project it can build and is protecting <B name={target} />. Engineering tasks of “{project}” wait
        until this finishes.
      </Alert>
    );
  }
  if (repository.status === 'provisioning') {
    return (
      <Alert variant="info" role="note" title="Setting up the repository">
        The first engineering task of this project is creating the repository from the project template. Pull requests appear here once agents finish their changes.
      </Alert>
    );
  }
  if (repository.status === 'failed' && linked) {
    return (
      <Alert variant="warning" role="note" title="This repository can’t be used yet" className="[overflow-wrap:anywhere]">
        {repositoryFailureText(repository.failureDetail, failureContext)} Agents haven’t changed anything in it.
        {manage ? (
          // A live refresh that ends the failure removes these; focus then moves to the status note (§6.7).
          <FocusRescue targetId={REPOSITORY_STATUS_ID} className={ACTIONS}>
            <CheckAgainButton repositoryId={repository.id} name={repository.name} />
            <RemoveLinkDialog
              projectId={repository.project.id}
              projectName={project}
              repositoryId={repository.id}
              name={repository.name}
              target={target}
              createdTargetBranch={repository.createdTargetBranch}
            />
          </FocusRescue>
        ) : (
          ' An owner or admin can check it again once it’s fixed, or remove the link.'
        )}
      </Alert>
    );
  }
  if (repository.status === 'failed') {
    const projectHref = `/projects/${repository.project.id}`;
    return (
      <Alert variant="warning" role="note" title="The repository couldn’t be set up" className="[overflow-wrap:anywhere]">
        {repositoryFailureText(repository.failureDetail, failureContext)} No code was written. The task that tried to create it shows the details.{' '}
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
  if (repository.retargetFailureDetail) {
    const failed = repository.retargetFailedBranch;
    return (
      <Alert variant="warning" role="note" title="The target branch wasn’t changed" className="[overflow-wrap:anywhere]">
        Switching to {failed ? <B name={failed} /> : 'another branch'} failed
        {repository.retargetFailedAt ? (
          <>
            {' '}
            on <time dateTime={repository.retargetFailedAt}>{formatDateTime(repository.retargetFailedAt)}</time>
          </>
        ) : null}
        : {retargetFailureText(repository.retargetFailureDetail, { ...failureContext, target: failed })}. Agents still work against <B name={target} />.
        {manage ? ' You can try again from GitHub branches below.' : null}
      </Alert>
    );
  }
  return null;
}

/** §6.2.6: GitHub repositories that aren't failing, when the connection for their owner is missing or not working. */
function ConnectionNote({ repository, manage, connection }: { repository: RepositoryDetail; manage: boolean; connection: ConnectionState | null }) {
  if (repository.provider !== 'github' || repository.status === 'failed' || !connection || !repository.githubOwner) return null;
  const owner = repository.githubOwner;
  const sameOwner = connection.kind !== 'none' && connection.connection.ownerLogin.toLowerCase() === owner.toLowerCase();
  const reason = sameOwner ? connectionShortReason(connection, formatDateTime) : null;
  if (reason) {
    return (
      <Alert variant="destructive" role="note" title="Agents can’t work on this repository right now" className="[overflow-wrap:anywhere]">
        The GitHub connection isn’t working: {reason}.{' '}
        {manage ? (
          <Link href={INTEGRATIONS_GITHUB_HREF} className={LINK}>
            Fix the connection
          </Link>
        ) : (
          'An owner or admin can fix it.'
        )}
      </Alert>
    );
  }
  if (sameOwner) return null;
  return (
    <Alert variant="warning" role="note" title={`No GitHub connection for ${owner}`} className="[overflow-wrap:anywhere]">
      Agents can work on this repository only if GitHub is connected for {owner}, or if whoever runs AI Company set up the worker with its own GitHub account for it.
      {manage ? (
        <>
          {' '}
          <Link href={INTEGRATIONS_PATH} className={LINK}>
            Connect GitHub
          </Link>
        </>
      ) : null}
    </Alert>
  );
}

export function RepositoryStatusNotes({ repository, manage, connection }: { repository: RepositoryDetail; manage: boolean; connection: ConnectionState | null }) {
  return (
    <div className="grid gap-3">
      <div id={REPOSITORY_STATUS_ID} tabIndex={-1} className="grid scroll-mt-20 gap-3 rounded-md outline-none empty:hidden focus-visible:outline-2 focus-visible:outline-ring">
        <Note repository={repository} manage={manage} connection={connection} />
      </div>
      <ConnectionNote repository={repository} manage={manage} connection={connection} />
    </div>
  );
}
