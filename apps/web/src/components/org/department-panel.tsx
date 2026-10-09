'use client';

import Link from 'next/link';
import { useId } from 'react';
import { AGENT_ROLE_LABELS, type Department, MODEL_CATALOG } from '@aico/shared';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@aico/ui';
import type { DepartmentNode } from '@/lib/org-tree';
import { DeleteDepartmentDialog } from './delete-department-dialog';
import { DepartmentDialog } from './department-dialog';

const modelLabel = (id: string) => MODEL_CATALOG.find((m) => m.id === id)?.label ?? id;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function blockedReasonFor(node: DepartmentNode): string | null {
  const parts = [
    node.agents.length > 0 ? plural(node.agents.length, 'agent', 'agents') : null,
    node.children.length > 0 ? plural(node.children.length, 'sub-department', 'sub-departments') : null,
  ].filter(Boolean);
  return parts.length > 0 ? `This department still has ${parts.join(' and ')}. Move or delete them before deleting it.` : null;
}

/** Rendered under the page h1: the card title is the h2 and the agent list heading is an h3. */
export function DepartmentPanel({ node, departments, canManage }: { node: DepartmentNode; departments: Department[]; canManage: boolean }) {
  const titleId = useId();
  const { department, agents } = node;

  return (
    <Card role="region" aria-labelledby={titleId}>
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle id={titleId} className="min-w-0 break-words text-lg">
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
              <DeleteDepartmentDialog department={department} blockedReason={blockedReasonFor(node)} />
            </div>
          ) : null}
        </div>
        <CardDescription className="whitespace-pre-line break-words">{department.description ?? 'No description.'}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Agents ({agents.length})</h3>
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
                <Link href={`/organization/agents/${agent.id}`} className="min-w-0 flex-1 break-words font-medium underline-offset-4 hover:underline">
                  {agent.name}
                </Link>
                <span className="text-muted-foreground">{AGENT_ROLE_LABELS[agent.role]}</span>
                <span className="text-muted-foreground">{modelLabel(agent.currentConfig.model)}</span>
                <Badge variant={agent.enabled ? 'success' : 'neutral'}>{agent.enabled ? 'Enabled' : 'Disabled'}</Badge>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
