import type { Department } from '@aico/shared';
import type { AgentSummary } from './agent-summary';

export interface DepartmentNode {
  department: Department;
  agents: AgentSummary[];
  children: DepartmentNode[];
  depth: number;
}

function childrenByParent(departments: readonly Department[]): Map<string | null, Department[]> {
  const ids = new Set(departments.map((d) => d.id));
  const map = new Map<string | null, Department[]>();
  for (const department of departments) {
    const parent = department.parentDepartmentId && ids.has(department.parentDepartmentId) ? department.parentDepartmentId : null;
    map.set(parent, [...(map.get(parent) ?? []), department]);
  }
  return map;
}

/** Orphans (unknown parent) become top-level nodes; so does any department only reachable through a parent cycle. */
export function buildDepartmentTree(departments: readonly Department[], agents: readonly AgentSummary[]): DepartmentNode[] {
  const children = childrenByParent(departments);
  const agentsByDepartment = new Map<string, AgentSummary[]>();
  for (const agent of agents) {
    agentsByDepartment.set(agent.departmentId, [...(agentsByDepartment.get(agent.departmentId) ?? []), agent]);
  }
  const visited = new Set<string>();
  const makeNode = (department: Department, depth: number): DepartmentNode => {
    visited.add(department.id);
    return {
      department,
      agents: agentsByDepartment.get(department.id) ?? [],
      children: build(department.id, depth + 1),
      depth,
    };
  };
  const build = (parentId: string | null, depth: number): DepartmentNode[] =>
    (children.get(parentId) ?? []).filter((department) => !visited.has(department.id)).map((department) => makeNode(department, depth));

  const roots = build(null, 0);
  for (const department of departments) {
    if (!visited.has(department.id)) roots.push(makeNode(department, 0));
  }
  return roots;
}

export function descendantIds(departments: readonly Department[], id: string): Set<string> {
  const children = childrenByParent(departments);
  const result = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined || result.has(current)) continue;
    result.add(current);
    for (const child of children.get(current) ?? []) stack.push(child.id);
  }
  return result;
}

export function departmentOptions(
  departments: readonly Department[],
  excludeIds: ReadonlySet<string> = new Set(),
): { id: string; label: string }[] {
  const options: { id: string; label: string }[] = [];
  const walk = (nodes: DepartmentNode[]) => {
    for (const node of nodes) {
      if (excludeIds.has(node.department.id)) continue;
      options.push({ id: node.department.id, label: `${'— '.repeat(node.depth)}${node.department.name}` });
      walk(node.children);
    }
  };
  walk(buildDepartmentTree(departments, []));
  return options;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function joinParts(parts: string[]): string {
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * Why a department cannot be deleted, or null. Uses the API's counts, which stay correct when the loaded agent list is
 * truncated. Archived agents keep their department (history), so they block deletion too and are explained separately.
 */
export function blockedReasonFor(department: Pick<Department, 'agentCount' | 'archivedAgentCount'>, childCount: number): string | null {
  const { agentCount, archivedAgentCount } = department;
  if (archivedAgentCount > 0 && agentCount === 0 && childCount === 0) {
    return `This department still holds ${plural(archivedAgentCount, 'archived agent', 'archived agents')}. Archived agents keep their department for history, so it can’t be deleted in this version.`;
  }
  const parts = [
    agentCount > 0 ? plural(agentCount, 'agent', 'agents') : null,
    archivedAgentCount > 0 ? plural(archivedAgentCount, 'archived agent', 'archived agents') : null,
    childCount > 0 ? plural(childCount, 'sub-department', 'sub-departments') : null,
  ].filter((part) => part !== null);
  if (parts.length === 0) return null;
  if (archivedAgentCount > 0) {
    return `This department still has ${joinParts(parts)}. Move or delete the active ones; archived agents keep their department, so it can’t be deleted in this version.`;
  }
  return `This department still has ${parts.join(' and ')}. Move or delete them before deleting it.`;
}
