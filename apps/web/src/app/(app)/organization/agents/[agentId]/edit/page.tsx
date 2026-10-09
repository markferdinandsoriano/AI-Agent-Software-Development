import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { agentSchema, departmentListResponseSchema } from '@aico/shared';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@aico/ui';
import { AgentConfigForm } from '@/components/agents/agent-config-form';
import { AgentDetailsForm } from '@/components/agents/agent-details-form';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { apiGet } from '@/lib/api/client';
import { canManage } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Edit agent' };

export default async function EditAgentPage({ params }: { params: Promise<{ agentId: string }> }) {
  const id = z.uuid().safeParse((await params).agentId);
  if (!id.success) notFound();
  const [me, agent, departments] = await Promise.all([
    getMe(),
    apiGet(`/api/v1/agents/${id.data}`, agentSchema),
    apiGet('/api/v1/departments', departmentListResponseSchema),
  ]);
  if (!agent.ok) {
    if (agent.error.code === 'NOT_FOUND') notFound();
    return <ApiErrorState as="h1" error={agent.error} />;
  }
  if (!departments.ok) return <ApiErrorState as="h1" error={departments.error} />;
  const role = me.ok ? me.data.activeOrganization?.role : undefined;
  const a = agent.data;

  return (
    <>
      <PageHeader title={`Edit ${a.name}`} />
      {!role || !canManage(role) ? (
        <Alert variant="warning" title="Not allowed">
          Only owners and admins can edit agents.
        </Alert>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[20rem_1fr]">
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
              <CardDescription>Name, department and availability. These are not versioned.</CardDescription>
            </CardHeader>
            <CardContent>
              <AgentDetailsForm agent={{ id: a.id, name: a.name, enabled: a.enabled, departmentId: a.department.id }} departments={departments.data.items} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Configuration</CardTitle>
              <CardDescription>
                Saving creates version {a.currentConfig.version + 1}. Earlier versions are kept unchanged for audit and reproducibility.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <AgentConfigForm agent={a} />
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}
