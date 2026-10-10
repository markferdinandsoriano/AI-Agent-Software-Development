'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Department } from '@aico/shared';
import { Card, CardContent } from '@aico/ui';
import type { AgentSummary } from '@/lib/agent-summary';
import { buildDepartmentTree, type DepartmentNode } from '@/lib/org-tree';
import { cancelMainFocus } from './focus-after-delete';
import { DepartmentPanel } from './department-panel';
import { OrgChart } from './org-chart';

function findNode(nodes: DepartmentNode[], id: string | null): DepartmentNode | undefined {
  for (const node of nodes) {
    if (node.department.id === id) return node;
    const found = findNode(node.children, id);
    if (found) return found;
  }
  return undefined;
}

export function OrganizationView({
  departments,
  agents,
  canManage,
}: {
  departments: Department[];
  agents: AgentSummary[];
  canManage: boolean;
}) {
  const nodes = useMemo(() => buildDepartmentTree(departments, agents), [departments, agents]);
  const [selectedId, setSelectedId] = useState<string | null>(nodes[0]?.department.id ?? null);
  const [focusRequest, setFocusRequest] = useState<{ id: string; nonce: number } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const selected = findNode(nodes, selectedId) ?? nodes[0];
  const selectedKey = selected?.department.id;
  const announced = useRef(selectedKey);

  // Announce selection changes (not the initial render) so screen reader users learn the panel changed.
  useEffect(() => {
    if (!selected || announced.current === selected.department.id) return;
    announced.current = selected.department.id;
    const count = selected.agents.length;
    setAnnouncement(`Showing ${selected.department.name}, ${count} ${count === 1 ? 'agent' : 'agents'}`);
  }, [selected]);

  // After a delete, select the parent (or the first remaining department) and put focus on it.
  const onDeleted = useCallback(
    (deleted: Department) => {
      const parent = departments.find((d) => d.id === deleted.parentDepartmentId);
      const fallback = parent ?? departments.find((d) => d.id !== deleted.id && !d.parentDepartmentId) ?? departments.find((d) => d.id !== deleted.id);
      if (!fallback) return; // org is now empty: the request made by the delete action stays pending for the empty state
      cancelMainFocus();
      setSelectedId(fallback.id);
      setFocusRequest((current) => ({ id: fallback.id, nonce: (current?.nonce ?? 0) + 1 }));
    },
    [departments],
  );

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      <Card className="min-w-0 overflow-hidden">
        <CardContent className="pt-4">
          <OrgChart nodes={nodes} selectedId={selected?.department.id ?? null} onSelect={setSelectedId} focusRequest={focusRequest} />
        </CardContent>
      </Card>
      {selected ? <DepartmentPanel node={selected} departments={departments} canManage={canManage} onDeleted={onDeleted} /> : null}
    </div>
  );
}
