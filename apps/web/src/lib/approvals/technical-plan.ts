import { AGENT_ROLE_LABELS, type TechnicalPlanTask } from '@aico/shared';
import { joinWords } from '../artifacts/format';

/**
 * Wording of the technical-plan approval card (Phase 4 ux §6.2): what will run, what won't and why, what happens
 * next, and which roles the cost note names. Everything is computed from the approval's own payload.
 */

type Task = Pick<TechnicalPlanTask, 'role' | 'runnable'>;

const LEAD_WORDS = { UI_UX: 'UI/UX', FRONTEND: 'frontend', BACKEND: 'backend' } as const;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const count = (tasks: readonly Task[], role: TechnicalPlanTask['role']) => tasks.filter((task) => task.runnable && task.role === role).length;

/** "{n} tasks will run when the technical plan is approved: {a} UI/UX, {b} frontend and {c} backend." */
export function whatWillRunLead(tasks: readonly Task[]): string {
  const parts = (Object.keys(LEAD_WORDS) as (keyof typeof LEAD_WORDS)[])
    .map((role) => [count(tasks, role), LEAD_WORDS[role]] as const)
    .filter(([n]) => n > 0)
    .map(([n, word]) => `${n} ${word}`);
  const total = tasks.filter((task) => task.runnable).length;
  if (total === 0) return 'No task will run: none of these roles has an agent available.';
  return `${plural(total, 'task', 'tasks')} will run when the technical plan is approved${parts.length > 0 ? `: ${joinWords(parts)}` : ''}.`;
}

/** Why a task won't run now: Phase 5 roles, or no agent of an engineering role. */
export function notRunnableSuffix(task: Pick<TechnicalPlanTask, 'role'>): string {
  if (task.role === 'SECURITY' || task.role === 'QA') return '· runs in Phase 5';
  return `· no ${AGENT_ROLE_LABELS[task.role]} agent is available, so it will be blocked`;
}

/** True when a task that will run depends on a Security or QA task, which waits for Phase 5 (REQ-11). */
export function dependsOnPhase5(tasks: readonly Pick<TechnicalPlanTask, 'key' | 'role' | 'runnable' | 'dependsOn'>[]): boolean {
  const phase5 = new Set(tasks.filter((task) => task.role === 'SECURITY' || task.role === 'QA').map((task) => task.key));
  return tasks.some((task) => task.runnable && task.dependsOn.some((key) => phase5.has(key)));
}

/** "What happens next" (§6.2 item 6): only the steps whose roles will run. */
export function nextSteps(tasks: readonly Task[]): string[] {
  const steps: string[] = [];
  if (count(tasks, 'UI_UX') > 0) steps.push('The UI/UX agent writes a design spec from the backlog and this technical plan.');
  if (count(tasks, 'FRONTEND') + count(tasks, 'BACKEND') > 0) {
    steps.push(
      'Frontend and backend agents each change code on their own branch, in a workspace that holds only this project’s code.',
      'Install, build and test run in an isolated container. Build and test have no network access.',
      'Each pull request merges into main automatically when its checks pass and the tasks it depends on have merged. No person reviews the code first; security and QA review arrive in Phase 5.',
    );
  }
  return steps;
}

/** The cost note (§6.2 item 7), naming only the roles that will run; null when nothing runs. */
export function costNote(tasks: readonly Task[]): string | null {
  const roles = (Object.keys(LEAD_WORDS) as (keyof typeof LEAD_WORDS)[]).filter((role) => count(tasks, role) > 0).map((role) => LEAD_WORDS[role]);
  if (roles.length === 0) return null;
  return `Approving starts paid runs for the ${joinWords(roles)} ${roles.length === 1 ? 'agent' : 'agents'}. Coding runs take longer and usually cost more than planning runs, and no estimate is shown because cost depends on how much each agent changes. Each run counts toward its agent’s and the organization’s daily limits. A task whose checks fail or that conflicts with main runs again as a new attempt, and each attempt is paid.`;
}
