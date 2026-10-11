import Link from 'next/link';
import { AGENT_ROLE_LABELS, type Handoff } from '@aico/shared';
import { SUMMARY_ROW } from '@/components/projects/task-output';
import { RunStatusBadge, TaskStatusBadge } from '@/components/projects/status-badges';
import { artifactRefLabel, phaseForRole } from '@/lib/artifacts/format';
import { formatDateTime } from '@/lib/format';
import { taskAnchorId } from '@/lib/projects/format';
import { blockedShortLabel } from '@/lib/tasks/board';

const PROSE = 'max-w-prose whitespace-pre-wrap text-sm [overflow-wrap:anywhere]';
const LINK = 'inline-block py-0.5 underline underline-offset-4 [overflow-wrap:anywhere]';
const ANCHOR = 'scroll-mt-20 outline-none focus:outline-2 focus:outline-offset-2 focus:outline-ring';

export const handoffAnchorId = (taskId: string) => `handoff-${taskId}`;

/** "Ada (CEO)", the project creator, or the role with "(no agent yet)". */
export function fromName(handoff: Handoff): string {
  if (handoff.from.agent) return handoff.from.agent.name;
  return handoff.from.user?.name ?? 'Project owner';
}
function fromLabel(handoff: Handoff): string {
  const { agent } = handoff.from;
  return agent ? `${agent.name} (${AGENT_ROLE_LABELS[agent.role]})` : fromName(handoff);
}
export function toName(handoff: Handoff): string {
  return handoff.to.agent?.name ?? AGENT_ROLE_LABELS[handoff.to.role];
}
function toLabel(handoff: Handoff): string {
  const role = AGENT_ROLE_LABELS[handoff.to.role];
  return handoff.to.agent ? `${handoff.to.agent.name} (${role})` : `${role} (no agent yet)`;
}

const isEngineering = (handoff: Handoff) => handoff.from.role === 'ENGINEERING_LEAD';

function DocumentLinks({ label, refs }: { label: string; refs: Handoff['artifactsIn'] }) {
  if (refs.length === 0) return null;
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      {refs.map((ref) => (
        <Link key={ref.id} href={`/artifacts/${ref.id}`} className={LINK}>
          {artifactRefLabel(ref)}
        </Link>
      ))}
    </p>
  );
}

function ViewTask({ projectId, handoff }: { projectId: string; handoff: Handoff }) {
  return (
    <Link
      href={`/projects/${projectId}#${taskAnchorId(handoff.task.id)}`}
      className="inline-block w-fit py-0.5 text-sm underline underline-offset-4 [overflow-wrap:anywhere]"
    >
      View task<span className="sr-only">: “{handoff.task.title}”</span>
    </Link>
  );
}

function Entry({ projectId, handoff }: { projectId: string; handoff: Handoff }) {
  const anchor = handoffAnchorId(handoff.task.id);
  const root = handoff.from.kind === 'owner';
  const { task, latestRun } = handoff;
  return (
    <article id={anchor} tabIndex={-1} aria-labelledby={`${anchor}-title`} className={`grid gap-2 rounded-lg border border-border p-4 ${ANCHOR}`}>
      <h3 id={`${anchor}-title`} className="text-base font-semibold [overflow-wrap:anywhere]">
        {task.title}
      </h3>
      <p className="text-sm [overflow-wrap:anywhere]">
        {fromLabel(handoff)} <span aria-hidden="true">→</span>
        <span className="sr-only"> to </span> {toLabel(handoff)}
      </p>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <TaskStatusBadge status={task.status} />
        <span aria-hidden="true">·</span>
        <span>
          Handed over <time dateTime={task.createdAt}>{formatDateTime(task.createdAt)}</time>
        </span>
        {latestRun && task.status !== 'succeeded' ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1.5">
              Latest run: <RunStatusBadge status={latestRun.status} />
            </span>
          </>
        ) : null}
        {task.status === 'blocked' ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{blockedShortLabel(task.blockedReason)}</span>
          </>
        ) : null}
      </p>
      <details className="rounded-md border border-border px-3">
        <summary className={SUMMARY_ROW}>{root ? 'The brief' : 'What was asked'}</summary>
        <p className={`pb-3 ${PROSE}`}>{handoff.objective}</p>
      </details>
      <DocumentLinks label="Received:" refs={handoff.artifactsIn} />
      <DocumentLinks label="Produced:" refs={handoff.artifactsOut} />
      <ViewTask projectId={projectId} handoff={handoff} />
    </article>
  );
}

function EngineeringGroup({ projectId, lead, tasks }: { projectId: string; lead: Handoff | undefined; tasks: Handoff[] }) {
  // UI/UX, frontend and backend run now (Phase 4); only security and QA wait for Phase 5.
  const later = tasks.filter((t) => phaseForRole(t.to.role) === 5).length;
  const name = lead?.to.agent?.name ?? tasks[0]?.from.agent?.name ?? 'the Engineering Team Lead';
  return (
    <details className="rounded-lg border border-border px-4">
      <summary className={SUMMARY_ROW}>
        {tasks.length} engineering {tasks.length === 1 ? 'task' : 'tasks'} handed off
        {later > 0 ? `, ${later} for roles that run in Phase 5` : ''}
      </summary>
      <ol aria-label={`Engineering tasks from ${name}`} className="grid gap-2 pb-3">
        {tasks.map((handoff) => {
          const phase = phaseForRole(handoff.to.role);
          const anchor = handoffAnchorId(handoff.task.id);
          return (
            <li key={handoff.task.id}>
              <div id={anchor} tabIndex={-1} className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-sm text-sm ${ANCHOR}`}>
                <span className="font-medium [overflow-wrap:anywhere]">{handoff.task.title}</span>
                <span aria-hidden="true">·</span>
                <span className="text-muted-foreground">{AGENT_ROLE_LABELS[handoff.to.role]}</span>
                <span aria-hidden="true">·</span>
                <TaskStatusBadge status={handoff.task.status} />
                {phase ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-muted-foreground">Runs in Phase {phase}</span>
                  </>
                ) : null}
                <span aria-hidden="true">·</span>
                <ViewTask projectId={projectId} handoff={handoff} />
              </div>
            </li>
          );
        })}
      </ol>
    </details>
  );
}

/**
 * A project's handoffs in the API's order (ux spec §5.2): a record of delegation edges, not a chat. The Eng Lead's
 * engineering tasks sit in one closed group directly after its entry (U-7). Model-authored text renders as text.
 */
export function HandoffTimeline({ projectId, projectName, items }: { projectId: string; projectName: string; items: readonly Handoff[] }) {
  const engineeringByLead = new Map<string, Handoff[]>();
  const leadIds = new Set(items.filter((h) => !isEngineering(h)).map((h) => h.task.id));
  const orphans: Handoff[] = [];
  for (const handoff of items) {
    if (!isEngineering(handoff)) continue;
    const parent = handoff.task.parentTaskId;
    if (parent && leadIds.has(parent)) engineeringByLead.set(parent, [...(engineeringByLead.get(parent) ?? []), handoff]);
    else orphans.push(handoff);
  }
  return (
    <ol aria-label={`Handoffs for ${projectName}`} className="grid gap-3">
      {items
        .filter((handoff) => !isEngineering(handoff))
        .flatMap((handoff) => {
          const group = engineeringByLead.get(handoff.task.id);
          const nodes = [
            <li key={handoff.task.id}>
              <Entry projectId={projectId} handoff={handoff} />
            </li>,
          ];
          if (group) {
            nodes.push(
              <li key={`${handoff.task.id}-engineering`}>
                <EngineeringGroup projectId={projectId} lead={handoff} tasks={group} />
              </li>,
            );
          }
          return nodes;
        })}
      {orphans.length > 0 ? (
        <li>
          <EngineeringGroup projectId={projectId} lead={undefined} tasks={orphans} />
        </li>
      ) : null}
    </ol>
  );
}
