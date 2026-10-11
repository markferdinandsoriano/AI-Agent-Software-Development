import type { Agent } from '@aico/shared';

export interface Option {
  id: string;
  label: string;
}

/** Agents grouped by department, alphabetical; archived assignees (absent from the agent list) are added from the cards. */
export function agentGroups(agents: Agent[], items: readonly { assignee: { id: string; name: string; archived: boolean } | null }[]): { department: string; agents: Option[] }[] {
  const groups = new Map<string, Option[]>();
  const seen = new Set<string>();
  for (const agent of agents) {
    seen.add(agent.id);
    const label = agent.archivedAt ? `${agent.name} (archived)` : agent.name;
    groups.set(agent.department.name, [...(groups.get(agent.department.name) ?? []), { id: agent.id, label }]);
  }
  const archived: Option[] = [];
  for (const task of items) {
    if (!task.assignee || seen.has(task.assignee.id)) continue;
    seen.add(task.assignee.id);
    archived.push({ id: task.assignee.id, label: task.assignee.archived ? `${task.assignee.name} (archived)` : task.assignee.name });
  }
  const sorted = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([department, list]) => ({ department, agents: list.sort((a, b) => a.label.localeCompare(b.label)) }));
  return archived.length > 0 ? [...sorted, { department: 'Other agents', agents: archived }] : sorted;
}
