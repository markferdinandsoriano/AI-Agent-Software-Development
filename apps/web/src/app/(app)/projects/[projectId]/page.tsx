import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { candidateTag, DEFAULT_RELEASE_POLICY, nextWindowStart } from '@aico/shared';
import { Alert, Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { TechnicalPlanCard } from '@/components/approvals/technical-plan-card';
import { ProjectRepositorySection } from '@/components/github/project-repository-section';
import { HashFocus } from '@/components/artifacts/anchor';
import { LiveLine } from '@/components/live/live-line';
import { RefreshAt } from '@/components/live/live-events';
import { LiveRegion } from '@/components/live/live-region';
import { NoReleasePanel, showsNoReleasePanel } from '@/components/projects/no-release-panel';
import { ProjectControls } from '@/components/projects/project-controls';
import { ProjectSourceChip, ProjectSourcePanel, ProjectSourceProvider } from '@/components/projects/project-source-chip';
import { ProjectTotals } from '@/components/projects/project-totals';
import { showsTechnicalPlanCard, StatusBanner } from '@/components/projects/status-banner';
import { ProjectStatusBadge } from '@/components/projects/status-badges';
import { TaskTree } from '@/components/projects/task-tree';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getGitHubConnection } from '@/lib/data/github';
import { getOrganizationSettings } from '@/lib/data/organization';
import { getProject } from '@/lib/data/projects';
import { formatDateTime } from '@/lib/format';
import { connectionState } from '@/lib/github/format';
import { canManage, getActiveRole, isOwner } from '@/lib/permissions';
import { formatUtcSlot, opensNow } from '@/lib/releases/windows';
import { releaseFailureShort } from '@/lib/releases/format';
import { loadDefects } from '@/lib/data/defects';
import { outcomeNote } from '@/lib/projects/format';
import { getMe } from '@/lib/session';
import { waitingKey } from '@/lib/usage/format';
import { earliestFuture, TASK_RESET_OFFSET_MS } from '@/lib/usage/schedule';

type Props = { params: Promise<{ projectId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const id = z.uuid().safeParse((await params).projectId);
  const project = id.success ? await getProject(id.data) : null;
  return { title: project?.ok ? project.data.name : 'Project' };
}

const characters = new Intl.NumberFormat('en-US');

/**
 * The live view of one project. `LiveRegion` is the first child in every branch so a live refresh never remounts it
 * (its live region and its memory of the previous statuses survive, also into the error state).
 */
export default async function ProjectPage({ params }: Props) {
  const id = z.uuid().safeParse((await params).projectId);
  if (!id.success) notFound();
  const [me, result, settings] = await Promise.all([getMe(), getProject(id.data), getOrganizationSettings()]);
  if (!result.ok) {
    if (result.error.code === 'NOT_FOUND') notFound();
    return (
      <>
        <LiveRegion scope="project" projectId={id.data} snapshot={null} />
        <ApiErrorState as="h1" error={result.error} />
      </>
    );
  }
  const project = result.data;
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const owner = role !== undefined && isOwner(role);
  // GitHub ux §9: the link entry point, Owners and Admins only, while the project is linkable.
  const linkConnection = manage && project.linkable ? await getGitHubConnection() : null;
  const policy = settings.ok ? settings.data.releasePolicy : DEFAULT_RELEASE_POLICY;
  // Phase 6 (§11): the release task and its latest candidate drive the release block, the outcome and the cancel copy.
  const releaseTask = project.tasks.find((task) => task.kind === 'release') ?? null;
  const release = releaseTask?.release ?? null;
  const latestReleaseRun = releaseTask
    ? project.runs.filter((run) => run.taskId === releaseTask.id).sort((a, b) => a.attempt - b.attempt || a.createdAt.localeCompare(b.createdAt)).at(-1)
    : undefined;
  const windowStart = nextWindowStart(policy.windows, new Date()).toISOString();
  const phase = {
    freezeActive: policy.freeze.active,
    freezeReason: policy.freeze.reason,
    nextWindow: opensNow(windowStart) ? null : formatUtcSlot(windowStart),
    approverRole: policy.approverRole,
    securityReview: policy.securityReview,
    qaVerification: policy.qaVerification,
    maxFixRounds: policy.maxFixRounds,
  };
  // A completed project names the defects accepted and still open (Phase 5 ux §9.4): one facet read, no rows needed.
  const defects = project.status === 'completed' && project.repositoryId ? await loadDefects({ projectId: project.id }, 1) : null;
  const outcome = outcomeNote(
    project.status,
    project.tasks,
    manage,
    defects?.ok ? { accepted: defects.data.counts.byStatus.accepted, open: defects.data.counts.byStatus.open } : undefined,
    releaseTask
      ? {
          releaseId: release?.releaseId ?? null,
          finalTag: release?.status === 'released' ? `v${release.version}` : null,
          failureShort: releaseTask.status === 'failed' ? releaseFailureShort(latestReleaseRun?.failureDetail ?? null, project.repository?.targetBranch) : null,
        }
      : undefined,
    project.repository,
  );
  const technicalPlan = showsTechnicalPlanCard(project) && project.pendingApproval?.kind === 'technical_plan' ? project.pendingApproval : null;
  const snapshot = {
    project: project.status,
    tasks: project.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      parentTaskId: task.parentTaskId,
      blockedReason: task.blockedReason,
      assigneeRole: task.assigneeRole,
      assigneeName: task.assignee?.name ?? null,
      pullRequest: task.latestPullRequest ? { number: task.latestPullRequest.number, status: task.latestPullRequest.status } : null,
      approvalKind: task.approvalKind,
      waiting: waitingKey(task.waitingFor),
    })),
    release: release ? { name: project.name, tag: candidateTag(release.version, release.candidate), status: release.status, phase: release.phase } : null,
  };
  const awaiting = project.tasks.some((task) => task.status === 'awaiting_approval' && task.approvalKind !== 'quality_gate');
  const qualityGateTask = project.tasks.find((task) => task.status === 'awaiting_approval' && task.approvalKind === 'quality_gate')?.title ?? null;

  return (
    <>
      <LiveRegion scope="project" projectId={project.id} snapshot={snapshot} />
      <HashFocus />
      {/* Phase 7 ux §2.3: no event is sent when a window resets, so the page refreshes once after the earliest reset. */}
      <RefreshAt
        at={earliestFuture(project.tasks.flatMap((task) => [task.waitingFor?.resetsAt, task.release?.waitingFor?.resetsAt]), new Date())}
        offsetMs={TASK_RESET_OFFSET_MS}
      />
      <ProjectSourceProvider>
        <PageHeader
          wrapTitle
          title={project.name}
          description={
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <ProjectStatusBadge status={project.status} />
              <span aria-hidden="true">·</span>
              <span>
                Created <time dateTime={project.createdAt}>{formatDateTime(project.createdAt)}</time> by {project.createdBy.name}
              </span>
              {project.source ? (
                <>
                  <span aria-hidden="true">·</span>
                  <ProjectSourceChip source={project.source} />
                </>
              ) : null}
            </span>
          }
          actions={
            manage && (project.status === 'active' || project.status === 'paused') ? (
              <ProjectControls
                projectId={project.id}
                projectName={project.name}
                status={project.status}
                running={project.tasks.some((task) => task.status === 'running')}
                awaiting={awaiting}
                awaitingTechnicalPlan={awaiting && (project.pendingApproval?.kind ?? project.tasks.find((t) => t.status === 'awaiting_approval')?.approvalKind) === 'technical_plan'}
                openPullRequests={project.tasks.some((task) => task.latestPullRequest?.status === 'open')}
                qualityGateTask={qualityGateTask}
                github={project.repository?.provider === 'github'}
                targetBranch={project.repository?.targetBranch ?? null}
                releaseInFlight={release !== null && (release.status === 'building' || release.status === 'verifying' || release.status === 'verified')}
                productionDecisionTag={releaseTask?.status === 'awaiting_approval' && releaseTask.approvalKind === 'production_release' && release ? candidateTag(release.version, release.candidate) : null}
              />
            ) : null
          }
        />
        <div className="grid gap-6">
          <LiveLine className="-mt-4" />
          {project.source ? <ProjectSourcePanel source={project.source} /> : null}
          <StatusBanner project={project} manage={manage} />
          {manage && project.linkable ? (
            <ProjectRepositorySection
              project={{ id: project.id, name: project.name, status: project.status }}
              connection={linkConnection?.ok ? connectionState(linkConnection.data, new Date()) : null}
            />
          ) : null}
          {technicalPlan ? (
            <section>
              <TechnicalPlanCard
                approvalId={technicalPlan.id}
                project={project}
                createdAt={technicalPlan.createdAt}
                payload={technicalPlan.payload}
                manage={manage}
                nextApprovalId={null}
                headingLevel="h2"
                focusAfter="tasks"
              />
            </section>
          ) : null}
          {outcome ? (
            <Alert variant={outcome.tone} role="note">
              {outcome.text}
              {outcome.releaseLink ? (
                <>
                  {' '}
                  <Link href={`/releases/${outcome.releaseLink.releaseId}`} className="inline-block py-0.5 underline underline-offset-4">
                    Open {outcome.releaseLink.finalTag}
                  </Link>
                </>
              ) : null}
              {outcome.repositoryLink && project.repositoryId ? (
                <>
                  {' '}
                  <Link href={`/repositories/${project.repositoryId}`} className="inline-block py-0.5 underline underline-offset-4">
                    Open the repository
                  </Link>
                </>
              ) : null}
              {outcome.defectLinks?.accepted ? (
                <>
                  {' '}
                  <Link href={`/defects?projectId=${project.id}&status=accepted`} className="inline-block py-0.5 underline underline-offset-4">
                    View accepted defects
                  </Link>
                </>
              ) : null}
              {outcome.defectLinks?.open ? (
                <>
                  {' '}
                  <Link href={`/defects?projectId=${project.id}&status=open`} className="inline-block py-0.5 underline underline-offset-4">
                    View open defects
                  </Link>
                </>
              ) : null}
              {outcome.artifactsLink ? (
                <>
                  {' '}
                  <Link href={`/artifacts?projectId=${project.id}`} className="inline-block py-0.5 underline underline-offset-4">
                    View this project’s artifacts
                  </Link>
                </>
              ) : null}
            </Alert>
          ) : null}
          {showsNoReleasePanel(project) ? <NoReleasePanel project={project} manage={manage} owner={owner} releasesEnabled={policy.enabled} /> : null}
          <ProjectTotals project={project} />
          <Card aria-labelledby="brief-heading">
            <CardHeader>
              <CardTitle id="brief-heading">Brief</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2">
              <pre
                role="region"
                // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region must be keyboard reachable
                tabIndex={0}
                aria-label="Project brief"
                className="max-h-80 max-w-prose overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-sans text-sm [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {project.brief}
              </pre>
              <p className="text-xs text-muted-foreground tabular-nums">{characters.format(project.brief.length)} characters</p>
            </CardContent>
          </Card>
          <TaskTree project={project} manage={manage} phase={phase} />
          <Link href="/projects" className="w-fit py-1 text-sm underline underline-offset-4">
            Back to projects
          </Link>
        </div>
      </ProjectSourceProvider>
    </>
  );
}
