import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { DEFAULT_RELEASE_POLICY } from '@aico/shared';
import { Button } from '@aico/ui';
import { DeployDialog, ENVIRONMENT_STATUS_HEADING_ID, OPERATION_HEADING_ID, RollbackDialog, StartDialog, StopDialog, type TargetFields } from '@/components/environments/action-dialogs';
import { ProductionDeployNotes, StagingDeployNote } from '@/components/environments/deploy-notes';
import { isServing } from '@/components/environments/environment-card';
import { CurrentOperation, DeploymentHistory, EnvironmentReleases } from '@/components/environments/environment-detail';
import { CapacityNotice, FreezeNotice, WindowNotice } from '@/components/environments/notices';
import { RelativeTime } from '@/components/environments/relative-time';
import { HashFocus } from '@/components/artifacts/anchor';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { Dot } from '@/components/quality/parts';
import { EnvironmentAddress, EnvironmentStatusBadge, HealthBadge, LINK } from '@/components/releases/parts';
import { LoopbackWarning } from '@/components/releases/loopback-warning';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getOrganizationSettings } from '@/lib/data/organization';
import { getEnvironment, loadEnvironments, loadReleases } from '@/lib/data/releases';
import { environmentActions } from '@/lib/environments/actions';
import { deployOptions } from '@/lib/environments/deploy-options';
import { capacityView, environmentSentence, environmentWord, isActiveDeployment } from '@/lib/environments/format';
import { servedTag } from '@/lib/environments/group';
import { canManage, getActiveRole, isOwner } from '@/lib/permissions';
import { uuidParam } from '@/lib/releases/filters';
import { getMe } from '@/lib/session';

type Props = { params: Promise<{ environmentId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { environmentId } = await params;
  if (!UUID.test(environmentId)) return { title: 'Environment not found' };
  const result = await getEnvironment(environmentId, uuidParam((await searchParams).cursor));
  return { title: result.ok ? `${result.data.project.name} — ${environmentWord(result.data.name)}` : 'Environment' };
}

/**
 * Environment detail (Phase 6 ux §9): status, the current operation, current and previous release, the deployment
 * history, and the actions (deploy, roll back, stop, start) with their confirmations. Viewers read everything with
 * reasons hidden. Live: environment.status and deployment.status for this environment, approval.status of its project.
 */
export default async function EnvironmentPage({ params, searchParams }: Props) {
  const { environmentId } = await params;
  if (!UUID.test(environmentId)) notFound();
  const cursor = uuidParam((await searchParams).cursor);
  const [me, result, settings] = await Promise.all([getMe(), getEnvironment(environmentId, cursor), getOrganizationSettings()]);
  if (!result.ok) {
    if (result.error.status === 404) notFound();
    return (
      <>
        <LiveRegion scope="environment" environmentId={environmentId} projectId={undefined} snapshot={null} />
        <ApiErrorState as="h1" error={result.error} />
      </>
    );
  }
  const env = result.data;
  const [list, releases] = await Promise.all([loadEnvironments(env.project.id), loadReleases({ projectId: env.project.id }, 100)]);
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const owner = role !== undefined && isOwner(role);
  const policy = settings.ok ? settings.data.releasePolicy : DEFAULT_RELEASE_POLICY;
  const view = list.ok ? capacityView(list.data.capacity) : null;
  const production = env.name === 'production';
  const actions = environmentActions(env, { role, approverRole: env.approverRole, slotFree: view?.slotFree ?? true });
  const activeId = env.activeDeployment?.id;
  const active = env.deployments.find((d) => d.id === activeId && isActiveDeployment(d.status)) ?? null;
  const last = env.deployments.find((d) => !isActiveDeployment(d.status)) ?? null;
  const productionEnv = list.ok ? list.data.items.find((item) => item.name === 'production') : undefined;
  const currentTag = env.currentRelease?.tag ?? null;
  const target: TargetFields = {
    fields: { environmentId: env.id, projectId: env.project.id, environment: env.name, approverRole: env.approverRole },
    focusAfterId: OPERATION_HEADING_ID,
  };
  const snapshot = {
    health: env.health,
    active: active ? { id: active.id, action: active.action, tag: active.release?.tag ?? null, status: active.status, phase: active.phase } : null,
    last: last ? { id: last.id, action: last.action, tag: last.release?.tag ?? null, status: last.status } : null,
  };
  const title = `${env.project.name} — ${environmentWord(env.name)}`;
  const waitNote = production
    ? env.freeze.active
      ? 'Production deploys are frozen, so it waits until the freeze is lifted.'
      : null
    : null;
  const headerActions = manage ? (
    <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
      {actions.deploy.kind === 'shown' ? (
        <DeployDialog
          projectId={env.project.id}
          projectName={env.project.name}
          approverRole={env.approverRole}
          focusAfterId={OPERATION_HEADING_ID}
          targets={[
            {
              name: env.name,
              environmentId: env.id,
              options: releases.ok ? deployOptions(releases.data.items, env.name, env.currentRelease?.id ?? null) : [],
              currentTag,
              notes: production ? (
                <ProductionDeployNotes currentTag={currentTag} freeze={env.freeze} windows={policy.windows} nextWindowStart={env.nextWindowStart} approverRole={env.approverRole} />
              ) : (
                <StagingDeployNote currentTag={currentTag} />
              ),
            },
          ]}
        />
      ) : null}
      {actions.rollback.kind === 'shown' ? (
        <RollbackDialog target={target} projectName={env.project.name} environment={env.name} currentTag={currentTag} previousTag={actions.rollback.tag ?? ''} />
      ) : null}
      {actions.stop.kind === 'shown' ? <StopDialog target={target} projectName={env.project.name} environment={env.name} currentTag={currentTag} /> : null}
      {actions.start.kind === 'shown' ? (
        <StartDialog target={target} projectName={env.project.name} environment={env.name} currentTag={currentTag} slots={view?.inUse ?? null} waitNote={waitNote} />
      ) : null}
    </div>
  ) : null;
  const unavailable = [actions.deploy, actions.rollback, actions.stop, actions.start].filter((entry) => entry.kind === 'text');

  return (
    <>
      <LiveRegion scope="environment" environmentId={env.id} projectId={env.project.id} snapshot={snapshot} />
      <PageHeader
        wrapTitle
        title={title}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <EnvironmentStatusBadge status={env.status} />
            {env.status === 'running' ? <HealthBadge health={env.health} /> : null}
            {env.status === 'running' && env.healthCheckedAt ? (
              <span>
                checked <RelativeTime iso={env.healthCheckedAt} />
              </span>
            ) : null}
            <Dot />
            <span className="[overflow-wrap:anywhere]">
              Project:{' '}
              <Link href={`/projects/${env.project.id}`} className="underline underline-offset-4">
                {env.project.name}
              </Link>
            </span>
          </span>
        }
        actions={headerActions}
      />
      <div className="grid gap-6">
        <HashFocus />
        <LiveLine className="-mt-4" />
        <LoopbackWarning urls={[env.url]} />
        {unavailable.length > 0 || actions.roleNote ? (
          <div className="grid gap-1 text-sm text-muted-foreground">
            {actions.roleNote ? <p>{actions.roleNote}</p> : null}
            {unavailable.map((entry, index) => (entry.kind === 'text' ? <p key={index}>{entry.text}</p> : null))}
          </div>
        ) : null}
        <section aria-labelledby={ENVIRONMENT_STATUS_HEADING_ID} className="grid gap-2">
          <h2 id={ENVIRONMENT_STATUS_HEADING_ID} tabIndex={-1} className="scroll-mt-20 text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
            Status
          </h2>
          <p className="max-w-prose text-sm">
            {environmentSentence({
              name: env.name,
              status: env.status,
              health: env.health,
              currentTag,
              lastDeployment: env.lastDeployment,
              productionTag: servedTag(productionEnv?.currentRelease ?? null),
              stoppedBy: env.lastDeployment?.trigger === 'manual' ? (env.deployments.find((d) => d.id === env.lastDeployment?.id)?.requestedBy?.name ?? null) : null,
              activeAction: active?.status === 'running' ? active.action : null,
              activePhase: active?.status === 'running' ? active.phase : null,
              autoPromote: policy.productionApproval !== 'always',
            })}
          </p>
          {env.status === 'running' && env.health === 'unhealthy' ? (
            <p className="text-sm text-muted-foreground">Health is checked every minute from this computer. Three failures in a row mark it unhealthy; one success marks it healthy again.</p>
          ) : null}
          <EnvironmentAddress url={env.url} serving={isServing(env)} projectName={env.project.name} environment={env.name} />
          {production ? (
            <>
              <FreezeNotice freeze={env.freeze} owner={owner} />
              <WindowNotice windows={policy.windows} nextWindowStart={env.nextWindowStart} />
            </>
          ) : null}
          {view?.full ? <CapacityNotice view={view} running={list.ok ? list.data.items.filter((item) => item.desiredState === 'running') : []} manage={manage} /> : null}
          {env.project.status === 'cancelled' ? <p className="text-sm text-muted-foreground">This project is cancelled; its environments keep serving until stopped.</p> : null}
        </section>
        {active ? <CurrentOperation env={env} deployment={active} manage={manage} freezeReason={env.freeze.reason} /> : null}
        <EnvironmentReleases env={env} />
        <DeploymentHistory env={env} memberRole={role} cursor={cursor} />
        {cursor || env.nextCursor ? (
          <nav aria-label="Deployment pages" className="flex gap-2">
            {cursor ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/environments/${env.id}`}>Newest deployments</Link>
              </Button>
            ) : null}
            {env.nextCursor ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/environments/${env.id}?cursor=${encodeURIComponent(env.nextCursor)}`}>Older deployments</Link>
              </Button>
            ) : null}
          </nav>
        ) : null}
        <p className="flex flex-wrap gap-x-4 text-sm">
          <Link href="/environments" className={LINK}>
            All environments
          </Link>
          <Link href={`/releases?projectId=${env.project.id}`} className={LINK}>
            Releases of {env.project.name}
          </Link>
        </p>
      </div>
    </>
  );
}
