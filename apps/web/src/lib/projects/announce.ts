import { waitingAnnouncement } from '../usage/format';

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
    /** Coding tasks (Phase 4): the latest pull request's number and status. */
    pullRequest?: { number: number; status: string } | null;
    /** Phase 5: which approval an awaiting task waits for (a quality gate gets its own sentence). */
    approvalKind?: string | null;
    /** Phase 7: what a queued task waits for (`waitingKey`); gaining one is announced once (ux §2.4). */
    waiting?: string | null;
  }[];
  /** Phase 6 (§11.4): the release task's latest candidate. */
  release?: { name: string; tag: string; status: string; phase: string | null } | null;
}

const RELEASE_FAILED = new Set(['build_failed', 'verification_failed', 'rejected']);

/** "Release {tag} for “{project}”: {phase short}." only for a cut, a decision wait, production and a failure (§11.4). */
function releaseSentence(previous: StatusSnapshot['release'], next: StatusSnapshot['release']): string | null {
  if (!next) return null;
  const head = `Release ${next.tag} for “${next.name}”`;
  if (!previous || previous.tag !== next.tag) return `${head}: candidate cut.`;
  if (next.status === 'released' && previous.status !== 'released') return `${head}: in production.`;
  if (RELEASE_FAILED.has(next.status) && previous.status !== next.status) return `${head}: failed.`;
  if (next.phase === 'awaiting_approval' && previous.phase !== 'awaiting_approval') return `${head}: waiting for a production decision.`;
  return null;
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
const MAX_PULL_REQUEST_SENTENCES = 2;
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
 * One polite message per refresh, in order: new delegations (the Eng Lead's as one sentence), plan events (project or
 * technical plan), task status changes (at most three, then a count), pull request events (at most two; never checks or
 * merge steps), and the project's change last. Empty when nothing a listener needs changed. `pending` and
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
  // Engineering tasks wait for the technical plan; every other awaiting task waits for the CEO's plan.
  const isTechnical = (task: StatusSnapshot['tasks'][number]) => {
    const parent = task.parentTaskId === null ? undefined : byId.get(task.parentTaskId);
    return parent?.assigneeRole === 'ENGINEERING_LEAD';
  };
  const plan = { waiting: new Set<string>(), approved: new Set<string>(), rejected: new Set<string>() };
  const beforeTasks = new Map(previous.tasks.map((task) => [task.id, task]));
  const pullRequests: string[] = [];
  const mergedTasks = new Set<string>();
  for (const task of next.tasks) {
    const pr = task.pullRequest;
    if (!pr) continue;
    const old = beforeTasks.get(task.id)?.pullRequest ?? null;
    if (!old || old.number !== pr.number) {
      if (pr.status === 'open') pullRequests.push(`“${task.title}” opened pull request #${pr.number}.`);
      else if (pr.status === 'merged') pullRequests.push(`Pull request #${pr.number} for “${task.title}” merged.`);
      if (pr.status === 'merged') mergedTasks.add(task.id);
      continue;
    }
    if (old.status === pr.status) continue;
    if (pr.status === 'merged') {
      pullRequests.push(`Pull request #${pr.number} for “${task.title}” merged.`);
      mergedTasks.add(task.id);
    } else if (pr.status === 'closed') pullRequests.push(`Pull request #${pr.number} for “${task.title}” closed.`);
  }
  const changes: string[] = [];
  for (const task of next.tasks) {
    const old = before.get(task.id);
    // Phase 7 ux §2.4: a task that starts waiting for a usage window says so, instead of "is queued".
    if (task.waiting && old !== undefined && beforeTasks.get(task.id)?.waiting !== task.waiting) {
      changes.push(waitingAnnouncement(task.title, task.waiting));
      continue;
    }
    if (old === task.status) continue;
    const kind = isTechnical(task) ? 'The technical plan' : 'The plan';
    if (task.status === 'awaiting_approval') {
      if (task.approvalKind === 'production_release') continue;
      if (task.approvalKind === 'quality_gate') changes.push(`“${task.title}” is waiting for a quality-gate decision.`);
      else plan.waiting.add(kind);
      continue;
    }
    // A task that is new in this refresh never gets its own sentence (40 "is blocked" sentences can't happen).
    if (old === undefined) continue;
    const oldKind = beforeTasks.get(task.id)?.approvalKind;
    if (old === 'awaiting_approval' && oldKind !== 'quality_gate' && oldKind !== 'production_release') {
      if (task.status === 'cancelled' && task.blockedReason === 'plan_rejected') {
        plan.rejected.add(kind);
        continue;
      }
      if (task.status !== 'cancelled') plan.approved.add(kind);
    }
    if (task.status === 'cancelled' && projectCancelled) continue;
    // The merge is the success of a coding task: only the pull request sentence is said.
    if (task.status === 'succeeded' && mergedTasks.has(task.id)) continue;
    const sentence = Object.hasOwn(TASK_SENTENCES, task.status) ? TASK_SENTENCES[task.status] : undefined;
    if (sentence) changes.push(sentence(task.title));
  }
  for (const kind of plan.waiting) sentences.push(`${kind} is waiting for approval.`);
  for (const kind of plan.approved) sentences.push(`${kind} was approved.`);
  for (const kind of plan.rejected) sentences.push(`${kind} was rejected.`);
  sentences.push(...changes.slice(0, MAX_TASK_SENTENCES));
  const more = changes.length - MAX_TASK_SENTENCES;
  if (more > 0) sentences.push(`${more} more ${more === 1 ? 'task' : 'tasks'} changed.`);
  sentences.push(...pullRequests.slice(0, MAX_PULL_REQUEST_SENTENCES));
  const morePullRequests = pullRequests.length - MAX_PULL_REQUEST_SENTENCES;
  if (morePullRequests > 0) sentences.push(`${morePullRequests} more ${morePullRequests === 1 ? 'pull request' : 'pull requests'} changed.`);

  const release = releaseSentence(previous.release, next.release);
  if (release) sentences.push(release);
  const outcome = projectSentence(previous.project, next.project);
  if (outcome) sentences.push(outcome);
  return sentences.join(' ');
}
