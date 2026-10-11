import type { LiveEvent, LiveEventType } from '@aico/shared';
import { runStatusBadge } from '../projects/format';
import { BOARD_COLUMNS } from '../tasks/board';

/** Which page a live subscription belongs to; each has its own event filter (ux spec §1.4). */
export type LiveScope = 'project' | 'tasks' | 'activity' | 'approvals' | 'budget' | 'nav';

const SCOPE_TYPES: Record<Exclude<LiveScope, 'project'>, readonly LiveEventType[]> = {
  tasks: ['task.status', 'project.status', 'approval.status'],
  activity: ['run.status', 'run.cost'],
  approvals: ['approval.status', 'project.status'],
  budget: ['run.cost', 'budget.org_limit', 'agent.status'],
  nav: ['approval.status'],
};

export function liveFilter(scope: LiveScope, projectId?: string): (event: LiveEvent) => boolean {
  if (scope === 'project') return (event) => event.type === 'budget.org_limit' || (projectId !== undefined && event.projectId === projectId);
  const types = SCOPE_TYPES[scope];
  return (event) => types.includes(event.type);
}

const MAX_SENTENCES = 3;

function capped(changes: string[], more: (n: number) => string): string[] {
  const rest = changes.length - MAX_SENTENCES;
  return rest > 0 ? [...changes.slice(0, MAX_SENTENCES), more(rest)] : changes;
}

// Task Board ---------------------------------------------------------------------------------------------------

export interface BoardSnapshot {
  cards: { id: string; title: string; column: string }[];
}

const ANNOUNCED_COLUMNS = new Set(['running', 'awaiting', 'blocked', 'done', 'failed']);
const columnLabel = (key: string) => BOARD_COLUMNS.find((column) => column.key === key)?.label ?? key;

export function describeBoardChanges(previous: BoardSnapshot, next: BoardSnapshot): string {
  const before = new Map(previous.cards.map((card) => [card.id, card.column]));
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
  running: { id: string; agent: string; task: string }[];
  /** Run statuses of the runs on the page (recent runs and running now). */
  statuses: Record<string, string>;
}

export function describeActivityChanges(previous: ActivitySnapshot, next: ActivitySnapshot): string {
  const wasRunning = new Set(previous.running.map((run) => run.id));
  const isRunning = new Set(next.running.map((run) => run.id));
  const changes: string[] = [];
  for (const run of next.running) if (!wasRunning.has(run.id)) changes.push(`${run.agent} started “${run.task}”.`);
  for (const run of previous.running) {
    if (isRunning.has(run.id)) continue;
    const status = next.statuses[run.id];
    changes.push(status ? `${run.agent} finished “${run.task}”: ${runStatusBadge(status).label.toLowerCase()}.` : `${run.agent} finished “${run.task}”.`);
  }
  return capped(changes, (n) => `${n} more ${n === 1 ? 'run' : 'runs'} changed.`).join(' ');
}

// Approvals ----------------------------------------------------------------------------------------------------

export interface ApprovalsSnapshot {
  items: { id: string; project: string; status: string }[];
}

export function describeApprovalChanges(previous: ApprovalsSnapshot, next: ApprovalsSnapshot): string {
  const before = new Map(previous.items.map((item) => [item.id, item.status]));
  const decided: string[] = [];
  const created: string[] = [];
  for (const item of next.items) {
    const old = before.get(item.id);
    if (old === item.status) continue;
    if (item.status === 'pending') {
      if (old === undefined) created.push(`New plan waiting for approval: “${item.project}”.`);
      continue;
    }
    if (old !== 'pending') continue;
    if (item.status === 'approved') decided.push(`Plan for “${item.project}” approved.`);
    else if (item.status === 'rejected') decided.push(`Plan for “${item.project}” rejected.`);
    else if (item.status === 'cancelled') decided.push(`Plan for “${item.project}” was withdrawn because the project was cancelled.`);
  }
  return capped([...decided, ...created], (n) => `${n} more ${n === 1 ? 'approval' : 'approvals'} changed.`).join(' ');
}

// Budget -------------------------------------------------------------------------------------------------------

export interface BudgetSnapshot {
  organizationState: string;
  agents: { id: string; name: string; state: string }[];
}

const AGENT_SENTENCES: Record<string, (name: string) => string> = {
  near: (name) => `${name} is near its daily limit.`,
  over: (name) => `${name} reached its daily limit.`,
  suspended: (name) => `${name} was suspended by a budget limit.`,
};

export function describeBudgetChanges(previous: BudgetSnapshot, next: BudgetSnapshot): string {
  const sentences: string[] = [];
  if (next.organizationState === 'over' && previous.organizationState !== 'over') sentences.push('The organization reached its daily cost limit.');
  const before = new Map(previous.agents.map((agent) => [agent.id, agent.state]));
  const changes: string[] = [];
  for (const agent of next.agents) {
    const old = before.get(agent.id) ?? 'ok';
    if (old === agent.state) continue;
    const sentence = Object.hasOwn(AGENT_SENTENCES, agent.state) ? AGENT_SENTENCES[agent.state] : undefined;
    if (sentence) changes.push(sentence(agent.name));
  }
  sentences.push(...capped(changes, (n) => `${n} more ${n === 1 ? 'agent' : 'agents'} changed.`));
  return sentences.join(' ');
}
