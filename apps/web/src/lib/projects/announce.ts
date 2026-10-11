/** What the live region compares between two renders of a project page: statuses only, never tokens or costs. */
export interface StatusSnapshot {
  project: string;
  tasks: {
    id: string;
    title: string;
    status: string;
    parentTaskId: string | null;
    blockedReason?: string | null;
    /** Lets the Eng Lead's engineering tasks be announced as one sentence naming the agent. */
    assigneeRole?: string;
    assigneeName?: string | null;
  }[];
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

export function projectSentence(previous: string, next: string): string | null {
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
 * One polite message per refresh, in order: new delegations (the Eng Lead's as one sentence), plan events, task status changes (at most three, then a
 * count), and the project's change last. Empty when nothing a listener needs changed. `pending` and
 * `awaiting_approval` never get a per-task sentence, and a cancel's task cancellations are covered by the project's.
 */
export function describeStatusChanges(previous: StatusSnapshot, next: StatusSnapshot): string {
  const before = new Map(previous.tasks.map((task) => [task.id, task.status]));
  const byId = new Map(next.tasks.map((task) => [task.id, task]));
  const created = next.tasks.filter((task) => !before.has(task.id) && task.parentTaskId !== null);
  const engineering = new Map<string, number>();
  let delegated = 0;
  for (const task of created) {
    const parent = task.parentTaskId === null ? undefined : byId.get(task.parentTaskId);
    if (parent?.assigneeRole === 'ENGINEERING_LEAD') engineering.set(parent.id, (engineering.get(parent.id) ?? 0) + 1);
    else delegated += 1;
  }
  const sentences: string[] = [];
  if (delegated > 0) sentences.push(`The CEO delegated ${delegated} ${delegated === 1 ? 'task' : 'tasks'}.`);
  for (const [parentId, count] of engineering) {
    const name = byId.get(parentId)?.assigneeName ?? 'The Engineering Team Lead';
    sentences.push(`${name} proposed ${count} engineering ${count === 1 ? 'task' : 'tasks'}.`);
  }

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
    // A task that is new in this refresh never gets its own sentence (40 "is blocked" sentences can't happen).
    if (old === undefined) continue;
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
