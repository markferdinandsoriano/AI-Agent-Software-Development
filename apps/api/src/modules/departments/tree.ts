/** True when newParentId is departmentId or one of its descendants; fails closed (true) on pre-existing loops. */
export function wouldCreateCycle(
  departments: readonly { id: string; parentDepartmentId: string | null }[],
  departmentId: string,
  newParentId: string | null,
): boolean {
  const parentOf = new Map(departments.map((d) => [d.id, d.parentDepartmentId]));
  const visited = new Set<string>();
  let current = newParentId;
  while (current !== null) {
    if (current === departmentId || visited.has(current)) return true;
    visited.add(current);
    current = parentOf.get(current) ?? null;
  }
  return false;
}
