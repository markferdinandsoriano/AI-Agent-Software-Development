'use client';

import { useMemo, useState } from 'react';
import type { Agent, Department } from '@aico/shared';
import { Card, CardContent } from '@aico/ui';
import { buildDepartmentTree, type DepartmentNode } from '@/lib/org-tree';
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

export function OrganizationView({ departments, agents, canManage }: { departments: Department[]; agents: Agent[]; canManage: boolean }) {
  const nodes = useMemo(() => buildDepartmentTree(departments, agents), [departments, agents]);
  const [selectedId, setSelectedId] = useState<string | null>(nodes[0]?.department.id ?? null);
  const selected = findNode(nodes, selectedId) ?? nodes[0];

  return (
    <div className="grid gap-6 lg:grid-cols-[20rem_1fr]">
      <Card>
        <CardContent className="pt-4">
          <OrgChart nodes={nodes} selectedId={selected?.department.id ?? null} onSelect={setSelectedId} />
        </CardContent>
      </Card>
      {selected ? <DepartmentPanel node={selected} departments={departments} canManage={canManage} /> : null}
    </div>
  );
}
