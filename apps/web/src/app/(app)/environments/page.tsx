import type { Metadata } from 'next';
import Link from 'next/link';
import { DEFAULT_RELEASE_POLICY } from '@aico/shared';
import { Button } from '@aico/ui';
import { EnvironmentCard } from '@/components/environments/environment-card';
import { EnvironmentFilter } from '@/components/environments/environment-filter';
import { CapacityNotice, FreezeNotice } from '@/components/environments/notices';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { ProjectStatusBadge } from '@/components/projects/status-badges';
import { LoopbackWarning } from '@/components/releases/loopback-warning';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { getOrganizationSettings } from '@/lib/data/organization';
import { loadEnvironments } from '@/lib/data/releases';
import { capacityView, environmentWord, isReleaseStop } from '@/lib/environments/format';
import { groupByProject, releaseStopTag, servedTag } from '@/lib/environments/group';
import { canManage, getActiveRole, isOwner } from '@/lib/permissions';
import { uuidParam } from '@/lib/releases/filters';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Environments' };

const TITLE = 'Environments';
const DESCRIPTION =
  'Staging and production for each project, running in isolated containers on this computer. Apps can’t reach the internet or this computer’s other services, hold no secrets, and are reachable only from this computer.';
const LINK = 'inline-block py-1 underline underline-offset-4 [overflow-wrap:anywhere]';
/** V-12: paginate by project only above 20 projects. */
const PROJECTS_PAGE = 20;

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * Environments (Phase 6 ux §8): the capacity line (host-wide), the freeze, a project filter, and per project the
 * staging and production cards side by side from `sm`. Every role reads it; Owner and Admin get the emergency actions.
 */
export default async function EnvironmentsPage({ searchParams }: Props) {
  const params = await searchParams;
  const projectId = uuidParam(params.projectId);
  const page = Math.max(1, Number(Array.isArray(params.page) ? params.page[0] : (params.page ?? '1')) || 1);
  const [me, list, settings] = await Promise.all([getMe(), loadEnvironments(), getOrganizationSettings()]);
  if (!list.ok) {
    return (
      <>
        <LiveRegion scope="environments" projectId={projectId} snapshot={null} />
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <ApiErrorState error={list.error} />
      </>
    );
  }
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const owner = role !== undefined && isOwner(role);
  const policy = settings.ok ? settings.data.releasePolicy : DEFAULT_RELEASE_POLICY;
  const { items, freeze, nextWindowStart } = list.data;
  const view = capacityView(list.data.capacity);
  const allGroups = groupByProject(items);
  const groups = projectId ? allGroups.filter((group) => group.project.id === projectId) : allGroups;
  const shown = groups.slice((page - 1) * PROJECTS_PAGE, page * PROJECTS_PAGE);
  const more = groups.length > page * PROJECTS_PAGE;
  const snapshot = {
    items: groups.flatMap((group) =>
      [group.staging, group.production]
        .filter((env) => env !== null)
        .map((env) => ({
          id: env.id,
          project: env.project.name,
          name: env.name,
          health: env.health,
          status: env.status,
          last: env.lastDeployment ? { id: env.lastDeployment.id, action: env.lastDeployment.action, status: env.lastDeployment.status } : null,
          releaseStopTag: env.name === 'staging' && isReleaseStop('staging', env.lastDeployment) ? releaseStopTag(group) : null,
        })),
    ),
  };
  const live = <LiveRegion scope="environments" projectId={projectId} snapshot={snapshot} resetKey={projectId ?? ''} />;
  const running = items.filter((env) => env.desiredState === 'running');

  return (
    <>
      {live}
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <div className="grid gap-4">
        <LiveLine className="-mt-4" />
        <LoopbackWarning urls={shown.flatMap((group) => [group.staging?.url ?? null, group.production?.url ?? null])} />
        <CapacityNotice view={view} running={running} manage={manage} explainRelease />
        {manage ? null : <p className="text-sm text-muted-foreground">Owners and admins can deploy, roll back, stop and start environments.</p>}
        <FreezeNotice freeze={freeze} owner={owner} />
        {items.length === 0 ? (
          <EmptyState
            title="Nothing deployed yet"
            description="A project’s staging environment is created when its first release candidate is deployed, after every engineering task has merged. Production follows once a release is verified."
          />
        ) : (
          <>
            <EnvironmentFilter projects={allGroups.map((group) => ({ id: group.project.id, label: group.project.name }))} value={projectId ?? ''} />
            {groups.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                This project has no environments yet.{' '}
                <Link href="/environments" className={LINK}>
                  Show all projects
                </Link>
              </p>
            ) : null}
            {shown.map((group) => {
              const headingId = `project-${group.project.id}-environments`;
              const productionTag = servedTag(group.production?.currentRelease ?? null);
              const card = (env: NonNullable<typeof group.staging>) => (
                <EnvironmentCard
                  key={env.id}
                  env={env}
                  memberRole={role}
                  approverRole={policy.approverRole}
                  capacity={view}
                  freeze={freeze}
                  windows={policy.windows}
                  nextWindowStart={nextWindowStart}
                  productionTag={productionTag}
                  autoPromote={policy.productionApproval !== 'always'}
                  owner={owner}
                />
              );
              const placeholder = (name: 'staging' | 'production') => (
                <p key={name} className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                  {environmentWord(name)}: nothing deployed yet.
                </p>
              );
              return (
                <section key={group.project.id} aria-labelledby={headingId} className="grid gap-3">
                  <h2 id={headingId} className="flex flex-wrap items-center gap-2 text-lg font-semibold [overflow-wrap:anywhere]">
                    <Link href={`/projects/${group.project.id}`} className="underline underline-offset-4">
                      {group.project.name}
                    </Link>
                    {group.project.status !== 'active' ? <ProjectStatusBadge status={group.project.status} /> : null}
                  </h2>
                  {group.project.status === 'cancelled' ? <p className="text-sm text-muted-foreground">This project is cancelled; its environments keep serving until stopped.</p> : null}
                  <div className="grid items-start gap-3 sm:grid-cols-2">
                    {group.staging ? card(group.staging) : placeholder('staging')}
                    {group.production ? card(group.production) : placeholder('production')}
                  </div>
                </section>
              );
            })}
            {page > 1 || more ? (
              <nav aria-label="Project pages" className="flex gap-2">
                {page > 1 ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/environments?page=${page - 1}${projectId ? `&projectId=${projectId}` : ''}`}>Newer projects</Link>
                  </Button>
                ) : null}
                {more ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/environments?page=${page + 1}${projectId ? `&projectId=${projectId}` : ''}`}>Older projects</Link>
                  </Button>
                ) : null}
              </nav>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}
