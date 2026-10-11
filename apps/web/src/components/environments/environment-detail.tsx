import Link from 'next/link';
import type { Deployment, EnvironmentDetail, MemberRole } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { DeploymentStatusBadge, LINK, None, Tag } from '@/components/releases/parts';
import { LocalSlot } from '@/components/releases/local-time';
import { formatDateTime } from '@/lib/format';
import {
  actionPhases,
  deploymentActionIng,
  deploymentActionWord,
  deploymentByWord,
  deploymentFailureSentence,
  deploymentPhaseWord,
  deploymentStatusBadge,
  environmentLower,
} from '@/lib/environments/format';
import { formatStepDuration } from '@/lib/repositories/format';
import { deploymentLogHref } from '@/lib/releases/download-proxy';
import { approverWords } from '@/lib/releases/format';
import { formatUtcSlot } from '@/lib/releases/windows';
import { CancelRequestButton, ENVIRONMENT_STATUS_HEADING_ID, OPERATION_HEADING_ID } from './action-dialogs';

const TABLET = 'hidden sm:table-cell';
const DESKTOP = 'hidden lg:table-cell';

const tagOf = (deployment: Pick<Deployment, 'release'>) => deployment.release?.tag ?? null;

/** "Done", "In progress" or "Not started" for each phase of a running operation (§9.3). */
function stepState(phases: readonly string[], index: number, current: string | null): string {
  const at = current ? phases.indexOf(current) : -1;
  if (at < 0) return index === 0 ? 'In progress' : 'Not started';
  if (index < at) return 'Done';
  return index === at ? 'In progress' : 'Not started';
}

/**
 * Current operation (§9.3): what the pending or running deployment waits for, who asked, and Cancel request where it
 * hasn't touched the environment. A running operation can't be cancelled; it lists its steps as text.
 */
export function CurrentOperation({
  env,
  deployment,
  manage,
  freezeReason,
}: {
  env: EnvironmentDetail;
  deployment: Deployment;
  manage: boolean;
  freezeReason: string | null;
}) {
  const tag = tagOf(deployment);
  const what = `${deploymentActionWord(deployment.action).toLowerCase()}${tag ? ` ${tag}` : ''}`;
  const cancel = manage ? (
    <CancelRequestButton
      deploymentId={deployment.id}
      environmentId={env.id}
      projectId={env.project.id}
      name={`Cancel the request to ${what}`}
      focusAfterId={ENVIRONMENT_STATUS_HEADING_ID}
    />
  ) : null;
  let body;
  switch (deployment.status) {
    case 'awaiting_approval':
      body = (
        <>
          <p className="text-sm">
            Waiting for {approverWords(env.approverRole)} to approve deploying {tag ? <Tag>{tag}</Tag> : 'this release'} to production.
          </p>
          <p className="text-sm text-muted-foreground">
            Requested by {deployment.requestedBy?.name ?? 'a member'} <time dateTime={deployment.createdAt}>{formatDateTime(deployment.createdAt)}</time>.
          </p>
          {deployment.reason ? <p className="max-w-prose whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">Reason: “{deployment.reason}”</p> : null}
          {deployment.approvalId ? (
            <Link href={`/approvals#approval-${deployment.approvalId}`} className={`w-fit text-sm ${LINK}`}>
              {manage ? 'Go to the decision' : 'View the decision'}
            </Link>
          ) : null}
          {cancel}
        </>
      );
      break;
    case 'waiting':
      body = (
        <>
          <p className="text-sm">
            {deployment.notBefore ? (
              <>
                Deploys at the next deploy window: {formatUtcSlot(deployment.notBefore)}
                <LocalSlot iso={deployment.notBefore} />.
              </>
            ) : (
              <>
                Approved, but production deploys are frozen: <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">“{freezeReason ?? ''}”</span>. It deploys when the freeze is
                lifted.
              </>
            )}
          </p>
          {cancel}
        </>
      );
      break;
    case 'queued':
      body = (
        <>
          <p className="text-sm">
            Queued: {what}. It starts as soon as the deployment worker is free; operations never wait behind agents’ runs.
          </p>
          {cancel}
        </>
      );
      break;
    default: {
      const phases = actionPhases(deployment.action, env.name);
      body = (
        <>
          <p className="text-sm">
            {deploymentActionIng(deployment.action)}
            {tag ? ` ${tag}` : ''}: {deployment.phase ? deploymentPhaseWord(deployment.phase) : 'starting'}.
          </p>
          <ol aria-label="Steps" className="grid gap-1 text-sm">
            {phases.length === 0 ? (
              <li>
                Stopping — <span className="font-medium">In progress</span>
              </li>
            ) : (
              phases.map((phase, index) => (
                <li key={phase}>
                  {deploymentPhaseWord(phase)} — <span className="font-medium">{stepState(phases, index, deployment.phase)}</span>
                </li>
              ))
            )}
          </ol>
          <p className="text-sm text-muted-foreground">
            A running operation can’t be cancelled. If it fails, {env.currentRelease?.tag ?? 'nothing'} keeps serving.
          </p>
        </>
      );
    }
  }
  return (
    <section aria-labelledby={OPERATION_HEADING_ID} className="grid gap-2">
      <h2 id={OPERATION_HEADING_ID} tabIndex={-1} className="scroll-mt-20 text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
        Current operation
      </h2>
      {body}
    </section>
  );
}

/** Releases (§9.1 item 7): current with since and verdict, previous with whether it can be rolled back to. */
export function EnvironmentReleases({ env }: { env: EnvironmentDetail }) {
  const since = env.deployments.find((d) => d.status === 'succeeded' && d.release?.id === env.currentRelease?.id)?.finishedAt ?? null;
  return (
    <section aria-labelledby="releases-heading" className="grid gap-2">
      <h2 id="releases-heading" className="text-lg font-semibold">
        Releases
      </h2>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Current</dt>
        <dd className="flex flex-wrap items-center gap-x-2">
          {env.currentRelease ? (
            <>
              <Link href={`/releases/${env.currentRelease.id}`} className={LINK}>
                <Tag>{env.currentRelease.tag}</Tag>
              </Link>
              {since ? (
                <span>
                  since <time dateTime={since}>{formatDateTime(since)}</time>
                </span>
              ) : null}
            </>
          ) : (
            'None'
          )}
        </dd>
        <dt className="text-muted-foreground">Previous</dt>
        <dd className="flex flex-wrap items-center gap-x-2">
          {env.previousRelease ? (
            <>
              <Link href={`/releases/${env.previousRelease.id}`} className={LINK}>
                <Tag>{env.previousRelease.tag}</Tag>
              </Link>
              <span className="text-muted-foreground">
                {env.previousRelease.imageRemoved ? 'Its image was removed, so it can’t be rolled back to.' : 'kept for roll back'}
              </span>
            </>
          ) : (
            'None'
          )}
        </dd>
      </dl>
    </section>
  );
}

function ByCell({ deployment }: { deployment: Deployment }) {
  const by = deploymentByWord({ trigger: deployment.trigger, requestedBy: deployment.requestedBy });
  return (
    <>
      {by.text}
      {by.sr ? <span className="sr-only">{by.sr}</span> : null}
    </>
  );
}

function ReasonText({ deployment, viewer }: { deployment: Deployment; viewer: boolean }) {
  if (viewer) {
    return (
      <span className="text-muted-foreground">
        <span aria-hidden="true">Hidden</span>
        <span className="sr-only">hidden from viewers</span>
      </span>
    );
  }
  return deployment.reason ? <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{deployment.reason}</span> : <None />;
}

/**
 * Deployment history (§9.6): newest first, 50 per page, with the failure sentence under the status, reasons for Owner
 * and Admin ("Hidden" for Viewers, V-7), and the log as a download through the same-origin proxy.
 */
export function DeploymentHistory({ env, memberRole, cursor }: { env: EnvironmentDetail; memberRole: MemberRole | undefined; cursor: string | undefined }) {
  const viewer = memberRole === 'VIEWER' || memberRole === undefined;
  const label = `Deployment history of ${env.project.name} ${environmentLower(env.name)}`;
  return (
    <section aria-labelledby="history-heading" className="grid min-w-0 gap-3">
      <h2 id="history-heading" className="text-lg font-semibold">
        Deployment history
      </h2>
      {env.deployments.length === 0 ? (
        <p className="text-sm text-muted-foreground">{cursor ? 'No older deployments.' : 'No deployments yet.'}</p>
      ) : (
        <Table containerLabel={label}>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead className={TABLET}>Action</TableHead>
              <TableHead className={DESKTOP}>By</TableHead>
              <TableHead className={TABLET}>Status</TableHead>
              <TableHead className={DESKTOP}>Phase reached</TableHead>
              <TableHead className={DESKTOP}>Duration</TableHead>
              <TableHead className={DESKTOP}>Reason</TableHead>
              <TableHead className={TABLET}>Log</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {env.deployments.map((deployment) => {
              const at = deployment.startedAt ?? deployment.createdAt;
              const tag = tagOf(deployment);
              const status = deploymentStatusBadge(deployment.status, { notBefore: deployment.notBefore });
              const failure = deploymentFailureSentence({ failureDetail: deployment.failureDetail, tag, currentTag: deployment.fromRelease?.tag ?? null });
              const duration = deployment.durationMs !== null ? formatStepDuration(deployment.durationMs) : null;
              const log = deployment.hasLog ? (
                <a href={deploymentLogHref(deployment.id, { environmentId: env.id })} className={LINK}>
                  Download log<span className="sr-only">: {deploymentActionWord(deployment.action).toLowerCase()}{tag ? ` ${tag}` : ''}, {formatDateTime(at)}</span>
                </a>
              ) : (
                <None />
              );
              return (
                <TableRow key={deployment.id}>
                  <TableRowHeader className="align-top">
                    <time dateTime={at}>{formatDateTime(at)}</time>
                    <span className="block text-xs text-muted-foreground sm:hidden">
                      {deploymentActionWord(deployment.action)}
                      {tag ? ` ${tag}` : ''} · {status.label}
                    </span>
                    <span className="block text-xs text-muted-foreground lg:hidden">
                      By <ByCell deployment={deployment} />
                      {duration ? <span className="sm:hidden"> · {duration}</span> : null}
                    </span>
                    {!viewer && deployment.reason ? (
                      <span className="block text-xs whitespace-pre-wrap [overflow-wrap:anywhere] sm:hidden">Reason: {deployment.reason}</span>
                    ) : null}
                    <span className="block sm:hidden">{deployment.hasLog ? log : null}</span>
                  </TableRowHeader>
                  <TableCell className={`${TABLET} align-top`}>
                    {deploymentActionWord(deployment.action)}{' '}
                    {deployment.release ? (
                      <Link href={`/releases/${deployment.release.id}`} className={LINK}>
                        <Tag>{deployment.release.tag}</Tag>
                      </Link>
                    ) : null}
                  </TableCell>
                  <TableCell className={`${DESKTOP} align-top`}>
                    <ByCell deployment={deployment} />
                  </TableCell>
                  <TableCell className={`${TABLET} align-top`}>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <DeploymentStatusBadge status={deployment.status} notBefore={deployment.notBefore} />
                      {deployment.status === 'running' && deployment.phase ? <span className="text-xs">{deploymentPhaseWord(deployment.phase)}</span> : null}
                    </span>
                    {failure ? <span className="block max-w-prose pt-1 text-xs text-muted-foreground">{failure}</span> : null}
                    {deployment.approvalId ? (
                      <Link href={`/approvals#approval-${deployment.approvalId}`} className={`text-xs ${LINK}`}>
                        View the approval
                      </Link>
                    ) : null}
                  </TableCell>
                  <TableCell className={`${DESKTOP} align-top`}>
                    {(deployment.status === 'failed' || deployment.status === 'rolled_back') && deployment.phase ? deploymentPhaseWord(deployment.phase) : <None />}
                  </TableCell>
                  <TableCell className={`${DESKTOP} align-top whitespace-nowrap tabular-nums`}>{duration ?? <None />}</TableCell>
                  <TableCell className={`${DESKTOP} align-top`}>
                    <ReasonText deployment={deployment} viewer={viewer} />
                  </TableCell>
                  <TableCell className={`${TABLET} align-top`}>{log}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

