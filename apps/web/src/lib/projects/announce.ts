/** What the live region compares between two renders of a project page: statuses only, never tokens or costs. */
export interface StatusSnapshot {
  project: string;
  tasks: { id: string; title: string; status: string; parentTaskId: string | null }[];
}

const TASK_SENTENCES: Record<string, (title: string) => string> = {
  queued: (title) => `“${title}” is queued.`,
  running: (title) => `“${title}” is running.`,
  succeeded: (title) => `“${title}” succeeded.`,
  failed: (title) => `“${title}” failed.`,
  blocked: (title) => `“${title}” is blocked.`,
  cancelled: (title) => `“${title}” was cancelled.`,
};

const PROJECT_SENTENCES: Record<string, string> = { completed: 'Project completed.', failed: 'Project failed.' };

const MAX_TASK_SENTENCES = 3;

/**
 * One polite message per refresh, in order: new delegations, task status changes (at most three, then a count), and
 * the project's terminal change last. Empty when nothing a listener needs changed. `pending` is never announced.
 */
export function describeStatusChanges(previous: StatusSnapshot, next: StatusSnapshot): string {
  const before = new Map(previous.tasks.map((task) => [task.id, task.status]));
  const created = next.tasks.filter((task) => !before.has(task.id) && task.parentTaskId !== null).length;
  const sentences: string[] = [];
  if (created > 0) sentences.push(`The CEO delegated ${created} ${created === 1 ? 'task' : 'tasks'}.`);

  const changes: string[] = [];
  for (const task of next.tasks) {
    const old = before.get(task.id);
    if (old === task.status) continue;
    const sentence = Object.hasOwn(TASK_SENTENCES, task.status) ? TASK_SENTENCES[task.status] : undefined;
    if (sentence) changes.push(sentence(task.title));
  }
  sentences.push(...changes.slice(0, MAX_TASK_SENTENCES));
  const more = changes.length - MAX_TASK_SENTENCES;
  if (more > 0) sentences.push(`${more} more ${more === 1 ? 'task' : 'tasks'} changed.`);

  const outcome = Object.hasOwn(PROJECT_SENTENCES, next.project) ? PROJECT_SENTENCES[next.project] : undefined;
  if (outcome && previous.project !== next.project) sentences.push(outcome);
  return sentences.join(' ');
}
