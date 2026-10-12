import { AGENT_ROLE_LABELS, TEST_PLAN_TASK_KEY, type TechnicalPlanTask } from '@aico/shared';
import { joinWords } from '../artifacts/format';

/**
 * Wording of the technical-plan approval card (Phase 4 ux §6.2, Phase 5 ux §8): what will run, what won't and why, what
 * happens next, and which roles the cost note names. Everything is computed from the approval's own payload (and, for
 * the review lines, the current policy and agents when the page could read them).
 */

type Task = Pick<TechnicalPlanTask, 'role' | 'runnable' | 'key'> & { estimate?: TechnicalPlanTask['estimate'] };

const TEST_PLAN_KEY = new RegExp(`^${TEST_PLAN_TASK_KEY}(-\\d+)?$`);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The orchestrator-added `qa-test-plan` task (A-12): its key, or a QA row without an estimate. */
export function isTestPlanTask(task: Pick<Task, 'role' | 'key'> & { estimate?: TechnicalPlanTask['estimate'] }): boolean {
  return task.role === 'QA' && (TEST_PLAN_KEY.test(task.key) || task.estimate === null);
}

/** The test plan first (it runs first), then the plan's order. */
export function orderPlanTasks<T extends Task>(tasks: readonly T[]): T[] {
  return [...tasks.filter(isTestPlanTask), ...tasks.filter((task) => !isTestPlanTask(task))];
}

const LEAD_WORDS = [
  ['UI_UX', 'UI/UX'],
  ['FRONTEND', 'frontend'],
  ['BACKEND', 'backend'],
  ['SECURITY', 'security'],
  ['QA', 'QA'],
] as const;

const runnableOf = (tasks: readonly Task[], role: TechnicalPlanTask['role']) => tasks.filter((task) => task.runnable && task.role === role && !isTestPlanTask(task)).length;
const codingRuns = (tasks: readonly Task[]) => (['FRONTEND', 'BACKEND', 'SECURITY', 'QA'] as const).some((role) => runnableOf(tasks, role) > 0);

/** "{n} tasks will run when the technical plan is approved: 1 test plan, {a} UI/UX, …, {d} security and {e} QA." */
export function whatWillRunLead(tasks: readonly Task[]): string {
  const testPlans = tasks.filter((task) => task.runnable && isTestPlanTask(task)).length;
  const parts = [
    ...(testPlans > 0 ? [`${testPlans} test plan`] : []),
    ...LEAD_WORDS.map(([role, word]) => [runnableOf(tasks, role), word] as const)
      .filter(([n]) => n > 0)
      .map(([n, word]) => `${n} ${word}`),
  ];
  const total = tasks.filter((task) => task.runnable).length;
  if (total === 0) return 'No task will run: none of these roles has an agent available.';
  return `${plural(total, 'task', 'tasks')} will run when the technical plan is approved${parts.length > 0 ? `: ${joinWords(parts)}` : ''}.`;
}

/** Why a task won't run now: no agent of its role (§8). The test plan adds that every coding task waits on it (S-14). */
export function notRunnableSuffix(task: Pick<Task, 'role' | 'key'> & { estimate?: TechnicalPlanTask['estimate'] }): string {
  if (isTestPlanTask(task)) return '· no QA agent is available, so it will be blocked, and every coding task waits on it';
  return `· no ${AGENT_ROLE_LABELS[task.role]} agent is available, so it will be blocked`;
}

/** "Reviews need {a Security|a QA|Security and QA} {agent|agents}: …" when reviews are on and reviewers are missing. */
export function missingReviewerLine(missing: readonly ('SECURITY' | 'QA')[]): string | null {
  if (missing.length === 0) return null;
  if (missing.length > 1) return 'Reviews need Security and QA agents: without them, coding tasks stop before any model call.';
  return `Reviews need ${missing[0] === 'SECURITY' ? 'a Security' : 'a QA'} agent: without it, coding tasks stop before any model call.`;
}

/** The current policy as far as the card needs it; null when the page couldn't read it (fallback wording). */
export interface PlanPolicy {
  maxRounds: number;
  /** At least one review is on. */
  reviewsOn: boolean;
}

/** "What happens next" (§8): only the steps whose roles will run. */
/** `targetBranch`: the project's repository's target branch, named only when the project already has a repository (GitHub ux §13 #19). */
export function nextSteps(tasks: readonly Task[], policy: PlanPolicy | null, targetBranch: string | null = null): string[] {
  const steps: string[] = [];
  if (tasks.some((task) => task.runnable && isTestPlanTask(task))) {
    steps.push('The QA agent writes a test plan that traces test cases to the requirements and to each task.');
  }
  if (runnableOf(tasks, 'UI_UX') > 0) steps.push('The UI/UX agent writes a design spec from the backlog and this technical plan.');
  if (codingRuns(tasks)) {
    steps.push(
      'Frontend, backend, security and QA agents each change code on their own branch. QA agents change only test files.',
      'Before anything is pushed, the change is scanned for secrets. Then install, build, lint and test run in isolated containers, and the dependencies are audited.',
    );
    if (!policy || policy.reviewsOn) {
      const rounds = policy ? `up to ${plural(policy.maxRounds, 'fix round', 'fix rounds')}` : 'a limited number of fix rounds';
      steps.push(`The Security and QA agents review each pull request. Blocking findings go back to the coding agent for ${rounds}; if any remain, an owner or admin decides.`);
    }
    steps.push(
      `A pull request merges into the project’s target branch${targetBranch ? ` (${targetBranch})` : ''} automatically once its quality gate passes and the tasks it depends on have merged.`,
    );
  }
  return steps;
}

/** The usage note (§8; Phase 7 ux §8.15), naming only the roles that will run; null when nothing runs. Without reviews, no review runs. */
export function costNote(tasks: readonly Task[], policy: PlanPolicy | null = null): string | null {
  const roles = [
    ...(tasks.some((task) => task.runnable && isTestPlanTask(task)) && runnableOf(tasks, 'QA') === 0 ? ['QA'] : []),
    ...LEAD_WORDS.filter(([role]) => runnableOf(tasks, role) > 0).map(([, word]) => word),
  ];
  if (roles.length === 0) return null;
  const lead = `Approving starts runs for the ${joinWords(roles)} ${roles.length === 1 ? 'agent' : 'agents'}.`;
  if (policy && !policy.reviewsOn) return `${lead} No estimate is shown because usage depends on what each agent changes.`;
  return `${lead} Each pull request also starts a security and a QA review run, and each fix round adds a coding run and two more reviews, so one task can use several times the usage of one coding run. No estimate is shown because usage depends on what each agent changes and finds.`;
}
