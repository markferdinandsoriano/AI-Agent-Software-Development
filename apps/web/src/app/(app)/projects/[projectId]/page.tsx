import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { Alert, Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { ProjectLiveUpdates } from '@/components/projects/project-live-updates';
import { ProjectTotals } from '@/components/projects/project-totals';
import { ProjectStatusBadge } from '@/components/projects/status-badges';
import { TaskTree } from '@/components/projects/task-tree';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getProject } from '@/lib/data/projects';
import { formatDateTime } from '@/lib/format';
import { canManage, getActiveRole } from '@/lib/permissions';
import { outcomeNote } from '@/lib/projects/format';
import { getMe } from '@/lib/session';

type Props = { params: Promise<{ projectId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const id = z.uuid().safeParse((await params).projectId);
  const project = id.success ? await getProject(id.data) : null;
  return { title: project?.ok ? project.data.name : 'Project' };
}

const characters = new Intl.NumberFormat('en-US');

/**
 * The live view of one project. `ProjectLiveUpdates` is the first child in every branch so a polling refresh never
 * remounts it (its live region and its memory of the previous statuses survive, also into the error state).
 */
export default async function ProjectPage({ params }: Props) {
  const id = z.uuid().safeParse((await params).projectId);
  if (!id.success) notFound();
  const [me, result] = await Promise.all([getMe(), getProject(id.data)]);
  if (!result.ok) {
    if (result.error.code === 'NOT_FOUND') notFound();
    return (
      <>
        <ProjectLiveUpdates snapshot={null} />
        <ApiErrorState as="h1" error={result.error} />
      </>
    );
  }
  const project = result.data;
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const active = project.status === 'active';
  const outcome = outcomeNote(project.status, project.tasks);
  const checkedAt = new Date().toISOString();
  const snapshot = {
    project: project.status,
    tasks: project.tasks.map((task) => ({ id: task.id, title: task.title, status: task.status, parentTaskId: task.parentTaskId })),
  };

  return (
    <>
      <ProjectLiveUpdates snapshot={snapshot} />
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
          </span>
        }
      />
      <div className="grid gap-6">
        <p className="-mt-4 text-xs text-muted-foreground">
          {active ? (
            <>
              Updates automatically every 3 seconds. Last checked <time dateTime={checkedAt}>{checkedAt.slice(11, 19)}</time> UTC.
            </>
          ) : (
            'This project has finished. The page no longer updates.'
          )}
        </p>
        {outcome ? (
          <Alert variant={outcome.tone} role="note">
            {outcome.text}
          </Alert>
        ) : null}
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
        <TaskTree project={project} manage={manage} />
        <Link href="/projects" className="w-fit py-1 text-sm underline underline-offset-4">
          Back to projects
        </Link>
      </div>
    </>
  );
}
