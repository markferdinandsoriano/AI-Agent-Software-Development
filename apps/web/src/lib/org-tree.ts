import type { Agent, Department } from '@aico/shared';

export interface DepartmentNode {
  department: Department;
  agents: Agent[];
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

export function buildDepartmentTree(departments: readonly Department[], agents: readonly Agent[]): DepartmentNode[] {
  const children = childrenByParent(departments);
  const agentsByDepartment = new Map<string, Agent[]>();
  for (const agent of agents) {
    agentsByDepartment.set(agent.department.id, [...(agentsByDepartment.get(agent.department.id) ?? []), agent]);
  }
  const visited = new Set<string>();
  const build = (parentId: string | null, depth: number): DepartmentNode[] =>
    (children.get(parentId) ?? [])
      .filter((department) => !visited.has(department.id))
      .map((department) => {
        visited.add(department.id);
        return {
          department,
          agents: agentsByDepartment.get(department.id) ?? [],
          children: build(department.id, depth + 1),
          depth,
        };
      });
  return build(null, 0);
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
