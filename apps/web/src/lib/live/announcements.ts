import type { LiveEvent, LiveEventType } from '@aico/shared';
import { kindLabel, kindLower } from '../artifacts/format';
import { projectSentence } from '../projects/announce';
import { runStatusBadge } from '../projects/format';
import { BOARD_COLUMNS } from '../tasks/board';
import { waitingAnnouncement } from '../usage/format';

/** Which page a live subscription belongs to; each has its own event filter (ux spec §1.4, Phase 4 ux §2.1). */
export type LiveScope =
  | 'project'
  | 'conversations'
  | 'tasks'
  | 'activity'
  | 'approvals'
  | 'usage'
  | 'artifacts'
  | 'repositories'
  | 'repository'
  | 'pullRequest'
  | 'defects'
  | 'defect'
  | 'releases'
  | 'release'
  | 'environments'
  | 'environment'
  | 'mcp'
  | 'mcpConnection'
  | 'importBoard'
  | 'nav';

/** The record a page follows. A `string` is a project id (project and conversations pages). */
export interface LiveTarget {
  projectId?: string;
  repositoryId?: string;
  pullRequestId?: string;
  /** Pull request page: its task first, then the tasks it depends on. Defects list: the task filter. */
  taskIds?: readonly string[];
  /** Defect detail page. */
  defectId?: string;
  /** Phase 6: release detail page. */
  releaseId?: string;
  /** Phase 6: environment detail page. */
  environmentId?: string;
  /** MCP server page (MCP UX §2.1). */
  connectionId?: string;
  /** Import Select step: the chosen board. */
  boardId?: string;
}

/** Conversations follows one project (ux spec §1.2): these types, filtered to its `projectId`. */
const CONVERSATION_TYPES: readonly LiveEventType[] = ['task.status', 'run.status', 'artifact.created', 'project.status'];

type FilteredScope =
  | 'project'
  | 'conversations'
  | 'repository'
  | 'pullRequest'
  | 'defects'
  | 'defect'
  | 'releases'
  | 'release'
  | 'environments'
  | 'environment'
  | 'mcpConnection'
  | 'importBoard';
const SCOPE_TYPES: Record<Exclude<LiveScope, FilteredScope>, readonly LiveEventType[]> = {
  artifacts: ['artifact.created'],
  // Phase 6 ux §2.1: the release task's card line shows the release phase.
  tasks: ['task.status', 'project.status', 'approval.status', 'pull_request.status', 'release.status'],
  repositories: ['repository.status', 'pull_request.status'],
  activity: ['run.status', 'run.cost'],
  // Quality-gate cards also refresh when their pull request closes while waiting (Phase 5 ux §2.1).
  // Phase 6: production cards refresh when their release changes or a manual request's deployment does.
  approvals: ['approval.status', 'project.status', 'pull_request.status', 'release.status', 'deployment.status'],
  mcp: ['mcp_connection.status'],
  // Phase 7 ux §2.3: usage figures and card states change with runs; a window reset is scheduled (RefreshAt).
  usage: ['run.cost', 'run.status', 'agent.status'],
  nav: ['approval.status'],
};

const REPOSITORY_TYPES: readonly LiveEventType[] = ['repository.status', 'pull_request.status', 'check_run.created'];

/**
 * An event without the id a page filters on refreshes that page anyway (Phase 4 ux §2.1 fallback): at most one
 * refresh per debounce window.
 */
const sameOrMissing = (value: string | undefined, wanted: string | undefined) => value === undefined || value === wanted;

export function liveFilter(scope: LiveScope, target: string | LiveTarget = {}): (event: LiveEvent) => boolean {
  const { projectId, repositoryId, pullRequestId, taskIds = [], defectId, releaseId, environmentId, connectionId, boardId } =
    typeof target === 'string' ? { projectId: target } : target;
  if (scope === 'mcpConnection') {
    // MCP UX §2.1: this connection's status and its boards.
    return (event) =>
      (event.type === 'mcp_connection.status' || event.type === 'external_board.status') && connectionId !== undefined && sameOrMissing(event.connectionId, connectionId);
  }
  if (scope === 'importBoard') {
    // Step 1 follows every connection and board; step 2 its board and that board's connection.
    return (event) => {
      if (event.type === 'external_board.status') return boardId === undefined || sameOrMissing(event.boardId, boardId);
      if (event.type === 'mcp_connection.status') return connectionId === undefined || sameOrMissing(event.connectionId, connectionId);
      return false;
    };
  }
  if (scope === 'releases') {
    // Phase 6 ux §2.1: any release change, or the project filter's.
    return (event) => event.type === 'release.status' && (projectId === undefined || sameOrMissing(event.projectId, projectId));
  }
  if (scope === 'release') {
    return (event) => {
      switch (event.type) {
        case 'release.status':
          // This release, or any release of its project (a successor cut, a sibling released).
          return sameOrMissing(event.releaseId, releaseId) || (projectId !== undefined && sameOrMissing(event.projectId, projectId));
        case 'release_review.created':
          return sameOrMissing(event.releaseId, releaseId);
        case 'deployment.status':
        case 'environment.status':
        case 'approval.status':
        case 'defect.status':
          return projectId !== undefined && sameOrMissing(event.projectId, projectId);
        default:
          return false;
      }
    };
  }
  if (scope === 'environments') {
    return (event) =>
      (event.type === 'environment.status' || event.type === 'deployment.status' || event.type === 'release.status') &&
      (projectId === undefined || sameOrMissing(event.projectId, projectId));
  }
  if (scope === 'environment') {
    return (event) => {
      if (event.type === 'environment.status' || event.type === 'deployment.status') return sameOrMissing(event.environmentId, environmentId);
      if (event.type === 'approval.status') return projectId !== undefined && sameOrMissing(event.projectId, projectId);
      return false;
    };
  }
  if (scope === 'defects') {
    // Phase 5 ux §2.1: defect changes matching the active project, pull request or task filter (any when unfiltered).
    return (event) =>
      event.type === 'defect.status' &&
      (projectId === undefined || sameOrMissing(event.projectId, projectId)) &&
      (pullRequestId === undefined || sameOrMissing(event.pullRequestId, pullRequestId)) &&
      (taskIds[0] === undefined || sameOrMissing(event.taskId, taskIds[0]));
  }
  if (scope === 'defect') {
    return (event) =>
      (event.type === 'defect.status' && defectId !== undefined && sameOrMissing(event.defectId, defectId)) ||
      (event.type === 'approval.status' && projectId !== undefined && sameOrMissing(event.projectId, projectId));
  }
  if (scope === 'project') return (event) => projectId !== undefined && event.projectId === projectId;
  if (scope === 'repository') {
    return (event) => REPOSITORY_TYPES.includes(event.type) && repositoryId !== undefined && sameOrMissing(event.repositoryId, repositoryId);
  }
  if (scope === 'pullRequest') {
    return (event) => {
      if (pullRequestId === undefined) return false;
      switch (event.type) {
        case 'pull_request.status':
          // This pull request, or a newer attempt of the same task.
          return event.pullRequestId === undefined || event.pullRequestId === pullRequestId || (event.taskId !== undefined && event.taskId === taskIds[0]);
        case 'check_run.created':
        case 'review.created':
        case 'defect.status':
          return sameOrMissing(event.pullRequestId, pullRequestId);
        case 'approval.status':
          // A quality-gate decision on this pull request (the approval event names the project).
          return projectId !== undefined && sameOrMissing(event.projectId, projectId);
        case 'task.status':
        case 'run.status':
          return event.taskId === undefined || taskIds.includes(event.taskId);
        default:
          return false;
      }
    };
  }
  if (scope === 'conversations') {
    return (event) => projectId !== undefined && event.projectId === projectId && CONVERSATION_TYPES.includes(event.type);
  }
  const types = SCOPE_TYPES[scope];
  return (event) => types.includes(event.type);
}

const MAX_SENTENCES = 3;

function capped(changes: string[], more: (n: number) => string): string[] {
  const rest = changes.length - MAX_SENTENCES;
  return rest > 0 ? [...changes.slice(0, MAX_SENTENCES), more(rest)] : changes;
}

/** Provider and window words for sentences (Phase 7 ux §0.1, §0.2). */
const providerName = (provider: string) => (provider === 'anthropic' ? 'Claude' : provider === 'openai' ? 'Codex' : provider);
const windowName = (window: string | null) => (window === 'five_hour' ? '5-hour window' : window === 'seven_day' ? 'weekly window' : 'usage');

// Task Board ---------------------------------------------------------------------------------------------------

export interface BoardSnapshot {
  /** `waiting` (Phase 7): what a queued card waits for (`waitingKey`). */
  cards: { id: string; title: string; column: string; waiting?: string | null }[];
}

const ANNOUNCED_COLUMNS = new Set(['running', 'awaiting', 'blocked', 'done', 'failed']);
const columnLabel = (key: string) => BOARD_COLUMNS.find((column) => column.key === key)?.label ?? key;

export function describeBoardChanges(previous: BoardSnapshot, next: BoardSnapshot): string {
  const before = new Map(previous.cards.map((card) => [card.id, card.column]));
  const waitedBefore = new Map(previous.cards.map((card) => [card.id, card.waiting ?? null]));
  let created = 0;
  let changed = 0;
  const moves: string[] = [];
  for (const card of next.cards) {
    const old = before.get(card.id);
    if (old === undefined) {
      created += 1;
      changed += 1;
      continue;
    }
    if (card.waiting && waitedBefore.get(card.id) !== card.waiting) {
      changed += 1;
      moves.push(waitingAnnouncement(card.title, card.waiting));
      continue;
    }
    if (old === card.column) continue;
    changed += 1;
    if (ANNOUNCED_COLUMNS.has(card.column)) moves.push(`“${card.title}” moved to ${columnLabel(card.column)}.`);
  }
  if (changed > 10) return `${changed} tasks changed.`;
  const sentences: string[] = [];
  if (created > 0) sentences.push(`${created} new ${created === 1 ? 'task' : 'tasks'}.`);
  sentences.push(...capped(moves, (n) => `${n} more ${n === 1 ? 'task' : 'tasks'} moved.`));
  return sentences.join(' ');
}

// Agent Activity -----------------------------------------------------------------------------------------------

export interface ActivitySnapshot {
  /** `purpose` (Phase 5): review runs are not announced when they start, and end with the review word. */
  running: { id: string; agent: string; task: string; purpose?: string }[];
  /** Run statuses of the runs on the page (recent runs and running now). */
  statuses: Record<string, string>;
  /** Phase 7: what each deferred run waits for (provider and window), when the run says. */
  deferrals?: Record<string, { provider: string; window: string | null }>;
}

export function describeActivityChanges(previous: ActivitySnapshot, next: ActivitySnapshot): string {
  const wasRunning = new Set(previous.running.map((run) => run.id));
  const isRunning = new Set(next.running.map((run) => run.id));
  const changes: string[] = [];
  for (const run of next.running) {
    // Two review runs start per round: announcing them would double the noise (Phase 5 ux §13.1).
    if (!wasRunning.has(run.id) && (run.purpose ?? 'task') === 'task') changes.push(`${run.agent} started “${run.task}”.`);
  }
  for (const run of previous.running) {
    if (isRunning.has(run.id)) continue;
    if (run.purpose === 'security_review' || run.purpose === 'qa_review') {
      changes.push(`${run.agent}’s ${run.purpose === 'security_review' ? 'security' : 'QA'} review of “${run.task}” finished.`);
      continue;
    }
    const status = next.statuses[run.id];
    if (status === 'deferred') {
      // Phase 7 ux §2.4: a deferral is waiting, never a failure.
      const deferral = next.deferrals?.[run.id];
      changes.push(
        deferral?.window
          ? `${run.agent}’s run on “${run.task}” is waiting for the ${providerName(deferral.provider)} ${windowName(deferral.window)}.`
          : `${run.agent}’s run on “${run.task}” is waiting for a usage window.`,
      );
      continue;
    }
    changes.push(status ? `${run.agent} finished “${run.task}”: ${runStatusBadge(status).label.toLowerCase()}.` : `${run.agent} finished “${run.task}”.`);
  }
  return capped(changes, (n) => `${n} more ${n === 1 ? 'run' : 'runs'} changed.`).join(' ');
}

// Approvals ----------------------------------------------------------------------------------------------------

export interface ApprovalsSnapshot {
  /** `kind` is absent on project plans recorded by older snapshots; it reads as a project plan. */
  items: { id: string; project: string; status: string; kind?: string; task?: string | null }[];
}

function qualityGateSentence(item: ApprovalsSnapshot['items'][number], old: string | undefined): string | null {
  const task = item.task ?? 'a task';
  if (item.status === 'pending') return old === undefined ? `New quality gate waiting for a decision: “${task}” in “${item.project}”.` : null;
  if (old !== 'pending') return null;
  if (item.status === 'approved') return `Quality gate for “${task}” accepted.`;
  if (item.status === 'rejected') return `Quality gate for “${task}” rejected.`;
  if (item.status === 'cancelled') return `Quality gate for “${task}” was withdrawn because the project was cancelled.`;
  return null;
}

/** Phase 6 ux §10.7: `task` carries the release tag for production cards. */
function productionSentence(item: ApprovalsSnapshot['items'][number], old: string | undefined): string | null {
  const tag = item.task ?? 'a release';
  if (item.status === 'pending') return old === undefined ? `New production release waiting for a decision: ${tag} of “${item.project}”.` : null;
  if (old !== 'pending') return null;
  if (item.status === 'approved') return `Production release ${tag} approved.`;
  if (item.status === 'rejected') return `Production release ${tag} rejected.`;
  if (item.status === 'cancelled') return `Production release ${tag} was withdrawn.`;
  return null;
}

/** The project-plan sentences are unchanged; technical plans say so (Phase 4 ux §6.7). */
export function describeApprovalChanges(previous: ApprovalsSnapshot, next: ApprovalsSnapshot): string {
  const before = new Map(previous.items.map((item) => [item.id, item.status]));
  const decided: string[] = [];
  const created: string[] = [];
  for (const item of next.items) {
    const old = before.get(item.id);
    if (old === item.status) continue;
    if (item.kind === 'production_release') {
      const sentence = productionSentence(item, old);
      if (sentence) (item.status === 'pending' ? created : decided).push(sentence);
      continue;
    }
    if (item.kind === 'quality_gate') {
      const sentence = qualityGateSentence(item, old);
      if (sentence) (item.status === 'pending' ? created : decided).push(sentence);
      continue;
    }
    const technical = item.kind === 'technical_plan';
    const plan = technical ? 'Technical plan' : 'Plan';
    if (item.status === 'pending') {
      if (old === undefined) created.push(`New ${technical ? 'technical plan' : 'plan'} waiting for approval: “${item.project}”.`);
      continue;
    }
    if (old !== 'pending') continue;
    if (item.status === 'approved') decided.push(`${plan} for “${item.project}” approved.`);
    else if (item.status === 'rejected') decided.push(`${plan} for “${item.project}” rejected.`);
    else if (item.status === 'cancelled') decided.push(`${plan} for “${item.project}” was withdrawn because the project was cancelled.`);
  }
  return capped([...decided, ...created], (n) => `${n} more ${n === 1 ? 'approval' : 'approvals'} changed.`).join(' ');
}

// Usage --------------------------------------------------------------------------------------------------------

/** One entry per subscription card (Owner and Admin); a Viewer's snapshot has none (ux §2.4). */
export interface UsageSnapshot {
  providers: { provider: string; state: string; window: string | null }[];
}


/**
 * Card state crossings, once each (Phase 7 ux §2.4): reaching and leaving the limit, and becoming near it from a normal
 * state. A first observation (no data → data) and every figure are silent.
 */
export function describeUsageChanges(previous: UsageSnapshot, next: UsageSnapshot): string {
  const before = new Map(previous.providers.map((card) => [card.provider, card.state]));
  const changes: string[] = [];
  for (const card of next.providers) {
    const old = before.get(card.provider);
    if (old === undefined || old === card.state) continue;
    const name = providerName(card.provider);
    if (card.state === 'limit_reached') changes.push(`${name} reached its ${windowName(card.window)} limit. New ${name} runs wait for the reset.`);
    else if (old === 'limit_reached') changes.push(`${name} runs can start again.`);
    else if (card.state === 'near' && old === 'normal') changes.push(`${name} is close to its usage limit.`);
  }
  return capped(changes, (n) => `${n} more ${n === 1 ? 'change' : 'changes'}.`).join(' ');
}

// Artifacts ----------------------------------------------------------------------------------------------------

export interface ArtifactsSnapshot {
  /** Only the newest page announces: rows never move on an older (cursor) page. */
  newest: boolean;
  items: { id: string; kind: string; title: string }[];
}

/** "New {kind}: “{title}”." once per new row, at most three, then a count (ux spec §3.4). */
export function describeArtifactChanges(previous: ArtifactsSnapshot, next: ArtifactsSnapshot): string {
  if (!next.newest) return '';
  const seen = new Set(previous.items.map((item) => item.id));
  const added = next.items.filter((item) => !seen.has(item.id)).map((item) => `New ${kindLower(item.kind)}: “${item.title}”.`);
  return capped(added, (n) => `${n} more new ${n === 1 ? 'artifact' : 'artifacts'}.`).join(' ');
}

// Agent Conversations ------------------------------------------------------------------------------------------

export interface ConversationsSnapshot {
  project: string;
  entries: {
    id: string;
    title: string;
    status: string;
    /** The handing role; engineering tasks are handed by the ENGINEERING_LEAD. Null for the owner. */
    fromRole: string | null;
    fromName: string;
    toName: string;
    artifactsOut: { id: string; kind: string; version: number }[];
  }[];
}

const HANDOFF_SENTENCES: Record<string, (title: string) => string> = {
  running: (title) => `“${title}” is running.`,
  succeeded: (title) => `“${title}” succeeded.`,
  failed: (title) => `“${title}” failed.`,
  blocked: (title) => `“${title}” is blocked.`,
  cancelled: (title) => `“${title}” was cancelled.`,
};

/**
 * One message per refresh (ux spec §5.3): new handoffs (engineering tasks as one sentence), status changes of
 * handoffs that existed before (pending and queued are silent), new documents, then the project's change.
 */
export function describeHandoffChanges(previous: ConversationsSnapshot, next: ConversationsSnapshot): string {
  const before = new Map(previous.entries.map((entry) => [entry.id, entry]));
  const sentences: string[] = [];

  const created = next.entries.filter((entry) => !before.has(entry.id));
  const handed = created.filter((entry) => entry.fromRole !== 'ENGINEERING_LEAD').map((entry) => `${entry.fromName} handed “${entry.title}” to ${entry.toName}.`);
  sentences.push(...handed.slice(0, MAX_SENTENCES));
  const engineeringBy = new Map<string, number>();
  for (const entry of created) if (entry.fromRole === 'ENGINEERING_LEAD') engineeringBy.set(entry.fromName, (engineeringBy.get(entry.fromName) ?? 0) + 1);
  for (const [name, count] of engineeringBy) sentences.push(`${name} handed off ${count} engineering ${count === 1 ? 'task' : 'tasks'}.`);

  const changes: string[] = [];
  for (const entry of next.entries) {
    const old = before.get(entry.id);
    if (!old || old.status === entry.status) continue;
    const sentence = Object.hasOwn(HANDOFF_SENTENCES, entry.status) ? HANDOFF_SENTENCES[entry.status] : undefined;
    if (sentence) changes.push(sentence(entry.title));
  }
  sentences.push(...capped(changes, (n) => `${n} more ${n === 1 ? 'handoff' : 'handoffs'} changed.`));

  const known = new Set(previous.entries.flatMap((entry) => entry.artifactsOut.map((artifact) => artifact.id)));
  for (const entry of next.entries) {
    for (const artifact of entry.artifactsOut) if (!known.has(artifact.id)) sentences.push(`${kindLabel(artifact.kind)} version ${artifact.version} is ready.`);
  }

  const outcome = projectSentence(previous.project, next.project);
  if (outcome) sentences.push(outcome);
  return sentences.join(' ');
}

// Defects (Phase 5 ux §6.3, §6.6) ------------------------------------------------------------------------------

export interface DefectsSnapshot {
  /** Only the first cursor page announces: rows never move on an older page. */
  newest: boolean;
  items: { id: string; status: string }[];
}

/** "{n} new defects." and "{n} defects changed status." (counts, one sentence each; first page only). */
export function describeDefectListChanges(previous: DefectsSnapshot, next: DefectsSnapshot): string {
  if (!next.newest) return '';
  const before = new Map(previous.items.map((item) => [item.id, item.status]));
  let created = 0;
  let changed = 0;
  for (const item of next.items) {
    const old = before.get(item.id);
    if (old === undefined) created += 1;
    else if (old !== item.status) changed += 1;
  }
  const sentences: string[] = [];
  if (created > 0) sentences.push(`${created} new ${created === 1 ? 'defect' : 'defects'}.`);
  if (changed > 0) sentences.push(`${changed} ${changed === 1 ? 'defect' : 'defects'} changed status.`);
  return sentences.join(' ');
}

export interface DefectSnapshot {
  status: string;
}

const DEFECT_WORDS: Record<string, string> = { open: 'open', fixed: 'fixed', accepted: 'accepted', wont_fix: 'won’t fix', obsolete: 'obsolete' };

/**
 * "Defect marked accepted." / "Defect marked won’t fix." after a resolution (§6.5), "This defect is now {status word}."
 * for other changes (§6.6). One region speaks both, so a decision made here is never announced twice.
 */
export function describeDefectChanges(previous: DefectSnapshot, next: DefectSnapshot): string {
  if (previous.status === next.status) return '';
  if (next.status === 'accepted' || next.status === 'wont_fix') return `Defect marked ${DEFECT_WORDS[next.status]}.`;
  return `This defect is now ${DEFECT_WORDS[next.status] ?? next.status}.`;
}
