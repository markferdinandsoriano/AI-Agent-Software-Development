import type { ProjectRun, ProjectTask } from '@aico/shared';
import { candidateTag } from '@aico/shared';
import { branchOr } from '../repositories/format';
import { askedBecauseSentence, fixRoundOfKey, phaseSentence, phaseShort, releaseFailureText, type PhaseContext } from '../releases/format';

/**
 * The release block on the project page (Phase 6 ux §11.2): which tasks are its fix tasks, how they group by round, and
 * the status line by task status (first match). Built from recorded statuses only.
 */

export const isReleaseTask = (task: Pick<ProjectTask, 'kind'>): boolean => task.kind === 'release';
export const isReleaseFixTask = (task: Pick<ProjectTask, 'delegationKey'>): boolean => fixRoundOfKey(task.delegationKey) !== null || (task.delegationKey?.startsWith('release-fix-') ?? false);

/** Fix tasks grouped by round, newest round first (§11.2 item 5). */
export function fixRounds(tasks: readonly ProjectTask[]): { round: number | null; tasks: ProjectTask[] }[] {
  const groups = new Map<number | null, ProjectTask[]>();
  for (const task of tasks) {
    const round = fixRoundOfKey(task.delegationKey);
    groups.set(round, [...(groups.get(round) ?? []), task]);
  }
  return [...groups.entries()].map(([round, list]) => ({ round, tasks: list })).sort((a, b) => (b.round ?? 0) - (a.round ?? 0));
}

export interface ReleaseStatusInput {
  task: ProjectTask;
  /** Engineering tasks of the plan (not the release, its fixes or the test plan). */
  engineering: readonly ProjectTask[];
  fixes: readonly ProjectTask[];
  runs: readonly ProjectRun[];
  phase: PhaseContext;
  manage: boolean;
  /** ADR 0020: the project's target branch ("nothing changed on {b}", GitHub ux §13 #23). */
  targetBranch?: string | null;
}

export interface ReleaseStatusLine {
  text: string;
  /** "Review the decision" / "View the decision" target, when a production decision is pending. */
  decisionHref?: string;
}

/** §11.2 item 2, first match. */
export function releaseStatusLine(input: ReleaseStatusInput): ReleaseStatusLine | null {
  const { task, engineering, fixes } = input;
  const release = task.release;
  const tag = release ? candidateTag(release.version, release.candidate) : null;
  const ctx: PhaseContext = { ...input.phase, fixRound: (release?.fixRound ?? 0) + 1, waitingFor: release?.waitingFor ?? null };
  switch (task.status) {
    case 'pending': {
      const openFixes = fixes.filter((fix) => fix.status !== 'succeeded');
      if (openFixes.length > 0 && release) {
        const round = Math.max(release.fixRound, 1);
        return { text: `Waiting for fix round ${round}: ${openFixes.length} fix ${openFixes.length === 1 ? 'task' : 'tasks'} must merge before candidate ${release.candidate + 1} is cut.` };
      }
      const done = engineering.filter((t) => t.status === 'succeeded').length;
      return { text: `Waits for every engineering task to merge (${done} of ${engineering.length} merged).` };
    }
    case 'queued':
      if (release?.phase === 'waiting_for_capacity' || release?.phase === 'waiting_for_window' || release?.phase === 'waiting_for_usage_window') {
        return { text: phaseSentence(release.phase, ctx) ?? 'Queued.' };
      }
      return { text: 'Queued. The release starts when the worker picks it up.' };
    case 'running':
      if (release?.phase) return { text: `Running — ${phaseShort(release.phase, ctx)} on ${tag}. ${phaseSentence(release.phase, ctx) ?? ''}`.trim() };
      return { text: 'Running — starting the release.' };
    case 'awaiting_approval':
      if (task.approvalKind === 'technical_plan') return null;
      return {
        text: `${tag ?? 'The release'} is verified and waits for a production decision${ctx.askedBecause ? `: ${askedBecauseSentence(ctx.askedBecause, ctx.askedCount ?? 0)}` : ''}.`,
        ...(release ? { decisionHref: `/releases/${release.releaseId}#decision-heading` } : {}),
      };
    case 'succeeded':
      if (release?.status === 'released') return { text: `Released: v${release.version} is in production.` };
      return { text: release ? `Finished without a new release: nothing changed on ${branchOr(input.targetBranch)} since ${tag}.` : 'Finished without a new release: releases were turned off when it ran.' };
    case 'failed': {
      const latest = [...input.runs].sort((a, b) => a.attempt - b.attempt || a.createdAt.localeCompare(b.createdAt)).at(-1);
      const text = releaseFailureText({
        failureDetail: latest?.failureDetail ?? null,
        manage: input.manage,
        previousTag: input.phase.previousTag ?? null,
        step: latest?.failedStep ?? null,
        targetBranch: input.targetBranch ?? null,
      });
      return { text: text ?? 'The release failed.' };
    }
    case 'blocked':
      // GitHub ux §1.8 (C-20): a linked repository's release task never runs; the project finished at merge.
      if (task.blockedReason === 'release_needs_template_repository') {
        return {
          text: 'Not released: releases and staging and production environments need a repository created from the project template, and this project’s repository was linked. The project finished when its pull requests merged.',
        };
      }
      if (task.blockedReason === 'dependency_not_satisfiable') return { text: 'An engineering or fix task failed, so the release can’t start. Retry that task; the release reopens when you do.' };
      if (task.blockedReason === 'agent_unavailable') {
        return {
          text: `No enabled Security or QA agent could review the release, so it stopped before cutting a candidate.${input.manage ? ' Register or enable one, then retry the release task.' : ''}`,
        };
      }
      return null;
    default:
      return null;
  }
}
