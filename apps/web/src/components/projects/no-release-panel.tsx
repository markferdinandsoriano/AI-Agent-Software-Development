import Link from 'next/link';
import { isCodingRole, type ProjectDetail } from '@aico/shared';
import { TaskLink } from './task-link';
import { CreateReleaseButton } from './create-release';
import { isReleaseFixTask } from '@/lib/projects/release-block';

const LINK = 'inline-block py-0.5 underline underline-offset-4';

/** The engineering tasks of the technical plan (children of the Engineering Lead's work task with a coding role). */
function engineeringTasks(project: ProjectDetail) {
  const lead = project.tasks.find((task) => task.assigneeRole === 'ENGINEERING_LEAD' && task.kind === 'work');
  return lead ? project.tasks.filter((task) => task.parentTaskId === lead.id && task.kind === 'work' && isCodingRole(task.assigneeRole) && !isReleaseFixTask(task)) : [];
}

/** Whether the project shows the panel (§11.3): no release task, and finished (or active with every engineering task done). */
export function showsNoReleasePanel(project: ProjectDetail): boolean {
  if (project.releaseTaskId !== null || project.tasks.some((task) => task.kind === 'release')) return false;
  if (project.status === 'completed' || project.status === 'failed') return true;
  const engineering = engineeringTasks(project);
  return project.status === 'active' && engineering.length > 0 && engineering.every((task) => ['succeeded', 'failed', 'cancelled', 'blocked'].includes(task.status));
}

/**
 * "No release" (Phase 6 ux §11.3): Owner and Admin get "Create release" when the preconditions the page can see hold;
 * otherwise the failing precondition is said in the same place (H5). Viewers read the text only.
 */
export function NoReleasePanel({ project, manage, owner, releasesEnabled }: { project: ProjectDetail; manage: boolean; owner: boolean; releasesEnabled: boolean }) {
  const engineering = engineeringTasks(project);
  const failed = engineering.filter((task) => task.status !== 'succeeded');
  // GitHub ux §1.8 (C-20): linked repositories get no releases yet, for any role, so there is nothing to offer.
  if (project.repository?.origin === 'linked') {
    return (
      <section aria-labelledby="release-heading" className="grid gap-2 rounded-lg border border-border bg-card p-4">
        <h2 id="release-heading" className="text-lg font-semibold">
          Release
        </h2>
        <p className="max-w-prose text-sm">
          This project’s repository was linked, and releases aren’t available for linked repositories yet, so nothing from it runs on staging or production.
        </p>
      </section>
    );
  }
  let action;
  if (!manage) action = <p className="text-sm">An owner or admin can create a release.</p>;
  else if (project.status === 'cancelled' || project.status === 'cancelling') action = <p className="text-sm">A cancelled project can’t be released.</p>;
  else if (!project.repository || project.repository.status !== 'ready') {
    action = <p className="text-sm">A release needs the project’s repository, and this project has none (it finished before code was written).</p>;
  } else if (engineering.length === 0 || failed.length > 0) {
    action = (
      <p className="text-sm">
        Every engineering task must succeed first.
        {failed.length > 0 ? (
          <>
            {' '}
            Retry the failed {failed.length === 1 ? 'task' : 'tasks'}:{' '}
            {failed.map((task, index) => (
              <span key={task.id}>
                {index > 0 ? ', ' : null}
                <TaskLink taskId={task.id}>“{task.title}”</TaskLink>
              </span>
            ))}
            .
          </>
        ) : null}
      </p>
    );
  } else if (!releasesEnabled) {
    action = (
      <p className="text-sm">
        Releases are turned off in the release policy.
        {owner ? (
          <>
            {' '}
            <Link href="/settings/release" className={LINK}>
              Turn releases on
            </Link>
          </>
        ) : null}
      </p>
    );
  } else action = <CreateReleaseButton projectId={project.id} projectName={project.name} owner={owner} targetBranch={project.repository.targetBranch} />;
  return (
    <section aria-labelledby="release-heading" className="grid gap-2 rounded-lg border border-border bg-card p-4">
      <h2 id="release-heading" className="text-lg font-semibold">
        Release
      </h2>
      <p className="max-w-prose text-sm">This project has no release yet, so nothing from it is running on staging or production.</p>
      {action}
    </section>
  );
}
