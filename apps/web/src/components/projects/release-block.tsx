import Link from 'next/link';
import type { ProjectRun, ProjectTask } from '@aico/shared';
import { AGENT_ROLE_LABELS, candidateTag } from '@aico/shared';
import { Badge } from '@aico/ui';
import { Dot } from '@/components/quality/parts';
import { releaseStatusWord, releaseVerdictBadge } from '@/lib/releases/format';
import { environmentStatusBadge, environmentWord } from '@/lib/environments/format';
import { formatUsd, sumUsd, taskAnchorId } from '@/lib/projects/format';
import { latestOf } from '@/lib/repositories/format';
import { fixRounds, releaseStatusLine } from '@/lib/projects/release-block';
import type { PhaseContext } from '@/lib/releases/format';
import { retryView } from '@/lib/projects/retry';
import { EngineeringTaskBlock, type EngineeringContext } from './engineering-task';
import { RetryTask } from './retry-task';
import { RunHistory } from './run-history';
import { TaskStatusBadge } from './status-badges';

const LINK = 'inline-block py-0.5 underline underline-offset-4 [overflow-wrap:anywhere]';
const SUMMARY_ROW = 'cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

function FixRound({ round, tasks, ctx }: { round: number | null; tasks: ProjectTask[]; ctx: EngineeringContext }) {
  return (
    <div className="grid gap-2">
      <h4 className="text-sm font-semibold">
        {round === null ? 'Release fixes' : `Fix round ${round}`} ({tasks.length} {tasks.length === 1 ? 'task' : 'tasks'})
      </h4>
      <ol className="grid gap-3 border-l border-border pl-3 sm:pl-4">
        {tasks.map((task) => (
          <li key={task.id}>
            <EngineeringTaskBlock task={task} ctx={ctx} />
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * The release block (Phase 6 ux §11.2): the release task with its phase, candidate, verdict and environments, its fix
 * tasks grouped by round (newest open, older collapsed) and its run history. It renders last in the engineering group.
 */
export function ReleaseBlock({
  task,
  engineering,
  fixes,
  runs,
  ctx,
  phase,
}: {
  task: ProjectTask;
  engineering: readonly ProjectTask[];
  fixes: readonly ProjectTask[];
  runs: readonly ProjectRun[];
  ctx: EngineeringContext;
  phase: PhaseContext;
}) {
  const anchor = taskAnchorId(task.id);
  const release = task.release;
  const line = releaseStatusLine({ task, engineering, fixes, runs, phase, manage: ctx.manage, targetBranch: ctx.repository?.targetBranch ?? null });
  const rounds = fixRounds([...fixes]);
  const [newest, ...older] = rounds;
  const dependenciesSucceeded = engineering.every((t) => t.status === 'succeeded');
  const cost = runs.length > 0 ? sumUsd(runs.flatMap((run) => [run.costUsd, run.reviewCostUsd])) : null;
  const retry = retryView(task, ctx.projectStatus, ctx.manage, dependenciesSucceeded);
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
        <span>{AGENT_ROLE_LABELS[task.assigneeRole]}</span>
        <Dot />
        {task.assignee ? (
          <Link href={`/organization/agents/${task.assignee.id}`} className={`${LINK} text-foreground`}>
            {task.assignee.name}
          </Link>
        ) : (
          <span>No agent yet</span>
        )}
        <Dot />
        <TaskStatusBadge status={task.status} />
        <Badge variant="outline">Release</Badge>
        {cost ? (
          <>
            <Dot />
            <span className="tabular-nums">Cost {formatUsd(cost)}</span>
          </>
        ) : null}
      </p>
      {line ? (
        <p className="max-w-prose text-sm">
          {line.text}
          {line.decisionHref ? (
            <>
              {' '}
              <Link href={line.decisionHref} className={LINK}>
                {ctx.manage ? 'Review the decision' : 'View the decision'}
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
      {release ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span>
            Candidate:{' '}
            <Link href={`/releases/${release.releaseId}`} className={`${LINK} font-mono text-xs`}>
              {candidateTag(release.version, release.candidate)}
            </Link>
          </span>
          <Dot />
          <span>{releaseStatusWord(release.status)}</span>
          {release.verdict ? (
            <>
              <Dot />
              <span>{releaseVerdictBadge(release.verdict).label}</span>
            </>
          ) : null}
          {release.fixRound > 0 ? (
            <>
              <Dot />
              <span>fix round {release.fixRound}</span>
            </>
          ) : null}
        </p>
      ) : null}
      {release && release.environments.length > 0 ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          {(['staging', 'production'] as const).map((name, index) => {
            const env = release.environments.find((e) => e.name === name);
            return (
              <span key={name} className="flex items-center gap-x-2">
                {index > 0 ? <Dot /> : null}
                {env ? (
                  <Link href={`/environments/${env.id}`} className={LINK}>
                    {environmentWord(name)}
                  </Link>
                ) : (
                  environmentWord(name)
                )}
                : {env ? environmentStatusBadge(env.status).label : 'Nothing deployed'}
              </span>
            );
          })}
        </p>
      ) : null}
      {newest ? (
        <div className="grid gap-3">
          <p className="text-sm text-muted-foreground">The system created these tasks from blocking release defects; they go through the same quality gate as other changes.</p>
          <FixRound round={newest.round} tasks={newest.tasks} ctx={ctx} />
          {older.length > 0 ? (
            <details className="rounded-md border border-border px-3">
              <summary className={SUMMARY_ROW}>Earlier fix rounds ({older.length})</summary>
              <div className="grid gap-3 pb-3">
                {older.map((group) => (
                  <FixRound key={group.round ?? 'none'} round={group.round} tasks={group.tasks} ctx={ctx} />
                ))}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}
      {retry.kind === 'button' ? (
        <p className="text-sm text-muted-foreground">Retrying starts a new release from {latestOf(ctx.repository?.targetBranch)}, with fresh fix rounds.</p>
      ) : null}
      <RetryTask view={retry} projectId={ctx.projectId} task={task} />
      {runs.length > 0 ? <RunHistory task={task} runs={runs} manage={ctx.manage} repository={ctx.repository ?? null} /> : null}
    </article>
  );
}
