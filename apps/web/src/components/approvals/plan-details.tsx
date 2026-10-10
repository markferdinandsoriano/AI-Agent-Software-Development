import { AGENT_ROLE_LABELS, isPlanningRole, type PlanTask, type ProjectPlanPayload } from '@aico/shared';
import { phaseForRole } from '@/lib/artifacts/format';

const PROSE = 'whitespace-pre-wrap [overflow-wrap:anywhere]';
/** Why a delegation won't run (ux spec §6.6): its role runs in a later phase, or no agent of a planning role is available. */
function notRunnableSuffix(task: PlanTask): string {
  const phase = phaseForRole(task.role);
  if (phase) return `· runs in Phase ${phase}`;
  return `· no ${AGENT_ROLE_LABELS[task.role]} agent is available, so it will be blocked`;
}

const SUMMARY_ROW = 'cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

/**
 * The CEO's plan as captured when the approval was created (A-24): summary and the delegated tasks. All of it is
 * model-authored text and renders as text only.
 */
export function PlanDetails({ plan, projectName, headingLevel = 'h4' }: { plan: ProjectPlanPayload; projectName: string; headingLevel?: 'h4' | 'h5' }) {
  const Heading = headingLevel;
  const runnable = plan.tasks.filter((task) => task.runnable);
  const titleByKey = new Map(plan.tasks.map((task) => [task.key, task.title]));
  const planningRoles = new Set(plan.tasks.filter((task) => isPlanningRole(task.role)).map((task) => task.role));
  return (
    <div className="grid gap-3">
      <div className="grid gap-1">
        <Heading className="text-sm font-semibold">CEO’s summary</Heading>
        <p
          role="region"
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region must be keyboard reachable
          tabIndex={0}
          aria-label={`CEO’s summary for ${projectName}`}
          className={`max-h-60 overflow-auto rounded-md bg-muted p-3 text-sm ${PROSE} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`}
        >
          {plan.summary}
        </p>
      </div>
      <div className="grid gap-1">
        <Heading className="text-sm font-semibold">Tasks that will run</Heading>
        <p className="text-sm">
          {runnable.length} {runnable.length === 1 ? 'task' : 'tasks'} will run when the plan is approved.
        </p>
        <ol className="grid gap-2">
          {plan.tasks.map((task) => (
            <li key={task.taskId} className="grid gap-1 rounded-md border border-border p-3 text-sm">
              <p>
                <span className={`font-medium ${PROSE}`}>{task.title}</span> · {AGENT_ROLE_LABELS[task.role]}
                {task.runnable ? null : <span className="text-muted-foreground"> {notRunnableSuffix(task)}</span>}
              </p>
              {task.dependsOn.length > 0 ? (
                <p className={`text-muted-foreground ${PROSE}`}>
                  After: {task.dependsOn.map((key) => `“${titleByKey.get(key) ?? key}”`).join(', ')}
                </p>
              ) : null}
              <details className="rounded-md px-1">
                <summary className={SUMMARY_ROW}>Objective and acceptance criteria</summary>
                <div className="grid gap-1 pb-2">
                  <p className={PROSE}>{task.objective}</p>
                  {task.acceptanceCriteria.length > 0 ? (
                    <ul className="grid list-disc gap-1 pl-5">
                      {task.acceptanceCriteria.map((criterion, index) => (
                        <li key={index} className={PROSE}>
                          {criterion}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </details>
            </li>
          ))}
        </ol>
        {planningRoles.size >= 2 ? (
          <p className="text-sm text-muted-foreground">
            Planning tasks always run in this order: Business Analyst, then Product Manager, then Engineering Team Lead.
          </p>
        ) : null}
      </div>
    </div>
  );
}
