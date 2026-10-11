import Link from 'next/link';
import { AGENT_ROLE_LABELS, type TechnicalPlanPayload, type TechnicalPlanTask } from '@aico/shared';
import { estimateLabel } from '@/lib/artifacts/format';
import { dependsOnPhase5, notRunnableSuffix, whatWillRunLead } from '@/lib/approvals/technical-plan';

const PROSE = 'whitespace-pre-wrap [overflow-wrap:anywhere]';
const SUMMARY_ROW = 'cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

function RunnableTask({ task, titleByKey }: { task: TechnicalPlanTask; titleByKey: ReadonlyMap<string, string> }) {
  return (
    <li className="grid gap-1 rounded-md border border-border p-3 text-sm">
      <p className="flex flex-wrap gap-x-1.5">
        <span className={`font-medium ${PROSE}`}>{task.title}</span>
        <span>· {AGENT_ROLE_LABELS[task.role]}</span>
        {task.agentName ? <span className="[overflow-wrap:anywhere]">· {task.agentName}</span> : null}
        <span>· {estimateLabel(task.estimate)}</span>
      </p>
      {task.dependsOn.length > 0 ? (
        <p className="text-muted-foreground [overflow-wrap:anywhere]">
          After:{' '}
          {task.dependsOn.map((key, index) => {
            const title = titleByKey.get(key);
            return (
              <span key={key}>
                {index > 0 ? ', ' : null}
                {title ? `“${title}”` : <code className="text-xs">{key}</code>}
              </span>
            );
          })}
        </p>
      ) : null}
      {task.traceIds.length > 0 ? (
        <p className="text-muted-foreground">
          Traces to:{' '}
          {task.traceIds.map((id, index) => (
            <span key={id}>
              {index > 0 ? ', ' : null}
              <code className="text-xs">{id}</code>
            </span>
          ))}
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
  );
}

/**
 * The Engineering Team Lead's technical plan as captured in the approval (Phase 4 ux §6.2 items 4–5): its summary,
 * a link to the full plan, and what will run. Model-authored text renders as text; trace ids are text, not links
 * (U-3: the full technical plan carries the cross-references).
 */
export function TechnicalPlanDetails({ plan, projectName, headingLevel = 'h4' }: { plan: TechnicalPlanPayload; projectName: string; headingLevel?: 'h3' | 'h4' }) {
  const Heading = headingLevel;
  const runnable = plan.tasks.filter((task) => task.runnable);
  const notRunnable = plan.tasks.filter((task) => !task.runnable);
  const titleByKey = new Map(plan.tasks.map((task) => [task.key, task.title]));
  return (
    <div className="grid gap-3">
      <div className="grid gap-1">
        <Heading className="text-sm font-semibold">Engineering Team Lead’s summary</Heading>
        <p
          role="region"
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region must be keyboard reachable
          tabIndex={0}
          aria-label={`Engineering Team Lead’s summary for ${projectName}`}
          className={`max-h-60 overflow-auto rounded-md bg-muted p-3 text-sm ${PROSE} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`}
        >
          {plan.summary}
        </p>
        <Link href={`/artifacts/${plan.technicalPlanArtifactId}`} className="w-fit py-1 text-sm underline underline-offset-4">
          Read the full technical plan
        </Link>
      </div>
      <div className="grid gap-2">
        <Heading className="text-sm font-semibold">What will run</Heading>
        <p className="text-sm">{whatWillRunLead(plan.tasks)}</p>
        {runnable.length > 0 ? (
          <ol className="grid gap-2">
            {runnable.map((task) => (
              <RunnableTask key={task.taskId} task={task} titleByKey={titleByKey} />
            ))}
          </ol>
        ) : null}
        {notRunnable.length > 0 ? (
          <details className="rounded-md border border-border px-3">
            <summary className={SUMMARY_ROW}>
              {notRunnable.length} {notRunnable.length === 1 ? 'task' : 'tasks'} won’t run now
            </summary>
            <ol className="grid gap-1 pb-3 text-sm">
              {notRunnable.map((task) => (
                <li key={task.taskId} className="[overflow-wrap:anywhere]">
                  <span className={PROSE}>{task.title}</span> · {AGENT_ROLE_LABELS[task.role]} <span className="text-muted-foreground">{notRunnableSuffix(task)}</span>
                </li>
              ))}
            </ol>
          </details>
        ) : null}
        {dependsOnPhase5(plan.tasks) ? (
          <p className="text-sm text-muted-foreground">Tasks that depend on a Phase 5 task wait for it and don’t run in this phase.</p>
        ) : null}
      </div>
    </div>
  );
}
