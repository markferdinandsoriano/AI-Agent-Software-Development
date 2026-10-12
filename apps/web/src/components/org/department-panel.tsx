'use client';

import Link from 'next/link';
import { useId } from 'react';
import { AGENT_ROLE_LABELS, type Department, MODEL_CATALOG } from '@aico/shared';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@aico/ui';
import { AgentStatusBadge } from '@/components/agents/agent-status-badge';
import { blockedReasonFor, type DepartmentNode } from '@/lib/org-tree';
import { DeleteDepartmentDialog } from './delete-department-dialog';
import { DepartmentDialog } from './department-dialog';

const modelLabel = (id: string) => MODEL_CATALOG.find((m) => m.id === id)?.label ?? id;

/** Rendered under the page h1: the card title is the h2 and the agent list heading is an h3. */
export function DepartmentPanel({
  node,
  departments,
  canManage,
  onDeleted,
}: {
  node: DepartmentNode;
  departments: Department[];
  canManage: boolean;
  onDeleted: (department: Department) => void;
}) {
  const titleId = useId();
  const { department, agents } = node;

  return (
    <Card role="region" aria-labelledby={titleId}>
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle id={titleId} className="min-w-0 text-lg [overflow-wrap:anywhere]">
            {department.name}
          </CardTitle>
          {canManage ? (
            <div className="flex flex-wrap gap-2">
              <DepartmentDialog
                mode="edit"
                departments={departments}
                department={department}
                trigger={
                  <Button variant="outline" size="sm">
                    Edit
                  </Button>
                }
              />
              <DepartmentDialog
                mode="create"
                departments={departments}
                defaultParentId={department.id}
                trigger={
                  <Button variant="outline" size="sm">
                    Add sub-department
                  </Button>
                }
              />
              <DeleteDepartmentDialog department={department} blockedReason={blockedReasonFor(department, node.children.length)} onDeleted={onDeleted} />
            </div>
          ) : null}
        </div>
        <CardDescription className="whitespace-pre-line [overflow-wrap:anywhere]">{department.description ?? 'No description.'}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Agents ({department.agentCount})</h3>
          {canManage ? (
            <Button asChild size="sm">
              <Link href={`/organization/agents/new?departmentId=${department.id}`}>Register agent here</Link>
            </Button>
          ) : null}
        </div>
        {agents.length === 0 ? (
          <p className="rounded-md border border-dashed border-border px-3 py-6 text-center text-sm text-muted-foreground">
            No agents in this department. Registered agents appear here with their role and model.
          </p>
        ) : (
          <ul className="grid divide-y divide-border rounded-md border border-border">
            {agents.map((agent) => (
              <li key={agent.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm">
                <Link href={`/organization/agents/${agent.id}`} className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere] underline-offset-4 hover:underline">
                  {agent.name}
                </Link>
                <span className="text-muted-foreground">{AGENT_ROLE_LABELS[agent.role]}</span>
                <span className="text-muted-foreground">{modelLabel(agent.model)}</span>
                <AgentStatusBadge enabled={agent.enabled} suspended={agent.suspended} archived={false} />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
