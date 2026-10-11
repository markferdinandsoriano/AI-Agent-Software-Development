/** What the live region compares between two renders of a project page: statuses only, never tokens or costs. */
export interface StatusSnapshot {
  project: string;
  tasks: { id: string; title: string; status: string; parentTaskId: string | null; blockedReason?: string | null }[];
}

const TASK_SENTENCES: Record<string, (title: string) => string> = {
  queued: (title) => `“${title}” is queued.`,
  running: (title) => `“${title}” is running.`,
  succeeded: (title) => `“${title}” succeeded.`,
  failed: (title) => `“${title}” failed.`,
  blocked: (title) => `“${title}” is blocked.`,
  cancelled: (title) => `“${title}” was cancelled.`,
};

const MAX_TASK_SENTENCES = 3;
const CANCELLING = new Set(['cancelling', 'cancelled']);

function projectSentence(previous: string, next: string): string | null {
  if (previous === next) return null;
  switch (next) {
    case 'active':
      if (previous === 'paused') return 'Project resumed.';
      return previous === 'completed' || previous === 'failed' ? 'Project reopened.' : null;
    case 'paused':
      return 'Project paused.';
    case 'cancelling':
      return 'Cancelling the project.';
    case 'cancelled':
      return 'Project cancelled.';
    case 'completed':
      return 'Project completed.';
    case 'failed':
      return 'Project failed.';
    default:
      return null;
  }
}

/**
 * One polite message per refresh, in order: new delegations, plan events, task status changes (at most three, then a
 * count), and the project's change last. Empty when nothing a listener needs changed. `pending` and
 * `awaiting_approval` never get a per-task sentence, and a cancel's task cancellations are covered by the project's.
 */
export function describeStatusChanges(previous: StatusSnapshot, next: StatusSnapshot): string {
  const before = new Map(previous.tasks.map((task) => [task.id, task.status]));
  const created = next.tasks.filter((task) => !before.has(task.id) && task.parentTaskId !== null).length;
  const sentences: string[] = [];
  if (created > 0) sentences.push(`The CEO delegated ${created} ${created === 1 ? 'task' : 'tasks'}.`);

  const projectCancelled = previous.project !== next.project && CANCELLING.has(next.project);
  let waiting = false;
  let approved = false;
  let rejected = false;
  const changes: string[] = [];
  for (const task of next.tasks) {
    const old = before.get(task.id);
    if (old === task.status) continue;
    if (task.status === 'awaiting_approval') {
      waiting = true;
      continue;
    }
    if (old === 'awaiting_approval') {
      if (task.status === 'cancelled' && task.blockedReason === 'plan_rejected') {
        rejected = true;
        continue;
      }
      if (task.status !== 'cancelled') approved = true;
    }
    if (task.status === 'cancelled' && projectCancelled) continue;
    const sentence = Object.hasOwn(TASK_SENTENCES, task.status) ? TASK_SENTENCES[task.status] : undefined;
    if (sentence) changes.push(sentence(task.title));
  }
  if (waiting) sentences.push('The plan is waiting for approval.');
  if (approved) sentences.push('The plan was approved.');
  if (rejected) sentences.push('The plan was rejected.');
  sentences.push(...changes.slice(0, MAX_TASK_SENTENCES));
  const more = changes.length - MAX_TASK_SENTENCES;
  if (more > 0) sentences.push(`${more} more ${more === 1 ? 'task' : 'tasks'} changed.`);

  const outcome = projectSentence(previous.project, next.project);
  if (outcome) sentences.push(outcome);
  return sentences.join(' ');
}
