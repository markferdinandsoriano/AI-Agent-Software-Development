import Link from 'next/link';
import type { EnvironmentSummary, MemberRole, ReleaseWindow } from '@aico/shared';
import { Dot } from '@/components/quality/parts';
import { EnvironmentAddress, EnvironmentStatusBadge, HealthBadge, LINK, Tag } from '@/components/releases/parts';
import { formatDateTime } from '@/lib/format';
import { environmentActions } from '@/lib/environments/actions';
import {
  type CapacityView,
  deploymentActionWord,
  deploymentByWord,
  deploymentStatusWord,
  environmentSentence,
  environmentWord,
  pendingLine,
} from '@/lib/environments/format';
import { RollbackDialog, StartDialog, StopDialog, type TargetFields } from './action-dialogs';
import { FreezeNotice, WindowNotice } from './notices';
import { RelativeTime } from './relative-time';

export const environmentCardTitleId = (id: string) => `environment-${id}-title`;

/** "Serving" for the address link (§0.11): running, or deploying with a release that still serves. */
export const isServing = (env: Pick<EnvironmentSummary, 'status' | 'currentRelease'>) => env.status === 'running' || (env.status === 'deploying' && env.currentRelease !== null);

export interface EnvironmentCardProps {
  env: EnvironmentSummary;
  memberRole: MemberRole | undefined;
  approverRole: 'ADMIN' | 'OWNER';
  capacity: CapacityView;
  freeze: { active: boolean; reason: string | null };
  windows: readonly ReleaseWindow[];
  nextWindowStart: string;
  /** The tag production received (REQ-130 sentence on a stopped staging). */
  productionTag: string | null;
  /** Production with nothing deployed: whether verified releases go there without approval. */
  autoPromote: boolean;
  owner: boolean;
}

/** Desired state only when it differs from the status (V-9). */
function desiredLine(env: EnvironmentSummary): string | null {
  if (env.desiredState === 'running' && (env.status === 'stopped' || env.status === 'failed')) return 'Should be running; the worker is restoring it.';
  if (env.desiredState === 'stopped' && env.status === 'running') return 'Should be stopped; the worker is stopping it.';
  return null;
}

/**
 * One environment card (Phase 6 ux §7): status and health as two words, the sentence, the release, the address, the
 * last operation or the pending request, notices (production only) and the emergency actions (roll back, stop, start).
 * Deploy needs a release choice and lives on the detail and release pages (V-10).
 */
export function EnvironmentCard(props: EnvironmentCardProps) {
  const { env } = props;
  const titleId = environmentCardTitleId(env.id);
  const actions = environmentActions(env, { role: props.memberRole, approverRole: props.approverRole, slotFree: props.capacity.slotFree });
  const target: TargetFields = {
    fields: { environmentId: env.id, projectId: env.project.id, environment: env.name, approverRole: props.approverRole },
    focusAfterId: titleId,
  };
  const production = env.name === 'production';
  const last = env.lastDeployment;
  const active = env.activeDeployment;
  const by = last ? deploymentByWord({ trigger: last.trigger, requestedBy: null }) : null;
  const desired = desiredLine(env);
  const manage = actions.roleNote !== 'Owners and admins can deploy, roll back, stop and start environments.';
  const mayDeployProduction = actions.deploy.kind !== 'hidden';
  const waitNote = production
    ? props.freeze.active
      ? 'Production deploys are frozen, so it waits until the freeze is lifted.'
      : null
    : null;
  return (
    <article aria-labelledby={titleId} className="grid content-start gap-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={titleId} tabIndex={-1} className="scroll-mt-20 text-base font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
          {environmentWord(env.name)}
        </h3>
        <EnvironmentStatusBadge status={env.status} />
        {env.status === 'running' ? (
          <span className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
            <HealthBadge health={env.health} />
            {env.healthCheckedAt ? (
              <span>
                · checked <RelativeTime iso={env.healthCheckedAt} />
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
      <p className="max-w-prose text-sm">
        {environmentSentence({
          name: env.name,
          status: env.status,
          health: env.health,
          currentTag: env.currentRelease?.tag ?? null,
          lastDeployment: last,
          productionTag: props.productionTag,
          activeAction: active?.action ?? null,
          autoPromote: props.autoPromote,
        })}
      </p>
      <p className="text-sm">
        {env.currentRelease ? (
          <>
            Release:{' '}
            <Link href={`/releases/${env.currentRelease.id}`} className={LINK}>
              <Tag>{env.currentRelease.tag}</Tag>
            </Link>
          </>
        ) : (
          'Nothing deployed'
        )}
      </p>
      <EnvironmentAddress url={env.url} serving={isServing(env)} projectName={env.project.name} environment={env.name} />
      {active ? (
        <p className="text-sm">
          {pendingLine({ action: active.action, status: active.status, tag: null, notBefore: active.notBefore })}{' '}
          <Link href={`/environments/${env.id}`} className={LINK} aria-label={`Details of the waiting request: ${env.project.name} ${environmentWord(env.name).toLowerCase()}`}>
            Details
          </Link>
        </p>
      ) : last ? (
        <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
          <span>
            Last: {deploymentActionWord(last.action)} by {by?.text}
            {by?.sr ? <span className="sr-only">{by.sr}</span> : null}
          </span>
          <Dot />
          <span>{deploymentStatusWord(last.status)}</span>
          <Dot />
          <time dateTime={last.finishedAt ?? last.createdAt}>{formatDateTime(last.finishedAt ?? last.createdAt)}</time>
        </p>
      ) : null}
      {desired ? <p className="text-sm text-muted-foreground">{desired}</p> : null}
      {production ? (
        <>
          <FreezeNotice freeze={props.freeze} owner={props.owner} compact />
          <WindowNotice windows={props.windows} nextWindowStart={props.nextWindowStart} />
        </>
      ) : null}
      {manage ? (
        actions.inProgress ? (
          <p className="text-sm">An operation is in progress.</p>
        ) : (
          <div className="grid gap-2">
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              {actions.rollback.kind === 'shown' ? (
                <RollbackDialog target={target} projectName={env.project.name} environment={env.name} currentTag={env.currentRelease?.tag ?? null} previousTag={actions.rollback.tag ?? ''} />
              ) : null}
              {actions.stop.kind === 'shown' ? <StopDialog target={target} projectName={env.project.name} environment={env.name} currentTag={env.currentRelease?.tag ?? null} /> : null}
              {actions.start.kind === 'shown' ? (
                <StartDialog
                  target={target}
                  projectName={env.project.name}
                  environment={env.name}
                  currentTag={env.currentRelease?.tag ?? null}
                  slots={props.capacity.inUse}
                  waitNote={waitNote}
                />
              ) : null}
            </div>
            {[actions.rollback, actions.start].map((entry, index) => (entry.kind === 'text' ? <p key={index} className="text-sm text-muted-foreground">{entry.text}</p> : null))}
            {env.status === 'failed' && production && mayDeployProduction ? (
              <Link href={`/environments/${env.id}`} className={`w-fit text-sm ${LINK}`}>
                Deploy a release
              </Link>
            ) : null}
          </div>
        )
      ) : null}
      <Link href={`/environments/${env.id}`} className={`w-fit text-sm ${LINK}`}>
        Details and history<span className="sr-only">: {env.project.name} {environmentWord(env.name).toLowerCase()}</span>
      </Link>
    </article>
  );
}
