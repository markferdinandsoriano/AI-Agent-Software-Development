import { AGENT_ROLE_LABELS, type ProjectTask } from '@aico/shared';
import { LabelledList, type RefContext, RefList } from '@/components/artifacts/ref-list';
import { estimateLabel } from '@/lib/artifacts/format';
import { taskAnchorId } from '@/lib/projects/format';
import { TaskStatusBadge } from './status-badges';
import { SUMMARY_ROW } from './task-output';
import { TaskLink } from './task-link';

const PROSE = 'max-w-prose whitespace-pre-wrap text-sm [overflow-wrap:anywhere]';
const PHASES: Record<string, number> = { role_not_runnable_until_phase_4: 4, role_not_runnable_until_phase_5: 5 };

/**
 * An engineering task proposed by the Eng Lead (ux spec §6.3): compact, with a one-line phase note instead of the
 * warning box (forty boxes would bury the page). Same anchor as every task block, so board links still land.
 */
export function EngineeringTaskBlock({ task, tasksById, refs }: { task: ProjectTask; tasksById: ReadonlyMap<string, ProjectTask>; refs: RefContext }) {
  const anchor = taskAnchorId(task.id);
  const role = AGENT_ROLE_LABELS[task.assigneeRole];
  const phase = task.status === 'blocked' && task.blockedReason !== null ? PHASES[task.blockedReason] : undefined;
  const dependencies = task.dependsOnTaskIds.map((id) => tasksById.get(id)).filter((t): t is ProjectTask => t !== undefined);
  return (
    <article
      id={anchor}
      tabIndex={-1}
      aria-labelledby={`${anchor}-title`}
      className="grid scroll-mt-20 gap-2 rounded-lg border border-border bg-card p-4 outline-none focus:outline-2 focus:outline-offset-2 focus:outline-ring"
    >
      <h3 id={`${anchor}-title`} className="text-base font-semibold [overflow-wrap:anywhere]">
        {task.title}
      </h3>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <span>{role}</span>
        <span aria-hidden="true">·</span>
        <span className="[overflow-wrap:anywhere]">{task.assignee?.name ?? 'No agent yet'}</span>
        <span aria-hidden="true">·</span>
        <TaskStatusBadge status={task.status} />
        {task.estimate ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{estimateLabel(task.estimate)}</span>
          </>
        ) : null}
      </p>
      {phase ? (
        <p className="text-sm">
          <span className="font-medium">Runs in Phase {phase}.</span> {role} agents don’t run yet.
        </p>
      ) : null}
      <RefList label="Traces to:" ids={task.traceIds} context={refs} />
      <LabelledList label="Depends on:">
        {dependencies.map((dependency) => (
          <TaskLink key={dependency.id} taskId={dependency.id}>
            “{dependency.title}”
          </TaskLink>
        ))}
      </LabelledList>
      <details className="rounded-md border border-border px-3">
        <summary className={SUMMARY_ROW}>Objective and acceptance criteria</summary>
        <div className="grid gap-2 pb-3">
          <p className={PROSE}>{task.objective}</p>
          {task.acceptanceCriteria.length > 0 ? (
            <ul className="grid list-disc gap-1 pl-5 text-sm">
              {task.acceptanceCriteria.map((criterion, index) => (
                <li key={index} className="max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {criterion}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </details>
    </article>
  );
}
