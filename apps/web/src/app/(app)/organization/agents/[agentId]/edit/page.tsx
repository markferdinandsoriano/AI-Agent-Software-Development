import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { departmentListResponseSchema } from '@aico/shared';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@aico/ui';
import { AgentConfigForm } from '@/components/agents/agent-config-form';
import { AgentDetailsForm } from '@/components/agents/agent-details-form';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { apiGet } from '@/lib/api/client';
import { getAgent } from '@/lib/data/agent';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ agentId: string }> }): Promise<Metadata> {
  const id = z.uuid().safeParse((await params).agentId);
  const agent = id.success ? await getAgent(id.data) : null;
  return { title: agent?.ok ? `Edit ${agent.data.name}` : 'Edit agent' };
}

export default async function EditAgentPage({ params }: { params: Promise<{ agentId: string }> }) {
  const id = z.uuid().safeParse((await params).agentId);
  if (!id.success) notFound();
  const [me, agent, departments] = await Promise.all([
    getMe(),
    getAgent(id.data),
    apiGet('/api/v1/departments', departmentListResponseSchema),
  ]);
  if (!agent.ok) {
    if (agent.error.code === 'NOT_FOUND') notFound();
    return <ApiErrorState as="h1" error={agent.error} />;
  }
  if (!departments.ok) return <ApiErrorState as="h1" error={departments.error} />;
  const role = getActiveRole(me);
  const current = agent.data;

  return (
    <>
      <PageHeader title={`Edit ${current.name}`} />
      {current.archivedAt ? (
        <Alert variant="warning" title="Not allowed">
          <p>Archived agents can’t be edited.</p>
          <Link href={`/organization/agents/${current.id}`} className="mt-1 inline-block py-1 underline underline-offset-4">
            Back to {current.name}
          </Link>
        </Alert>
      ) : !role || !canManage(role) ? (
        <Alert variant="warning" title="Not allowed">
          Only owners and admins can edit agents.
        </Alert>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
              <CardDescription>Name, department and availability. These are not versioned.</CardDescription>
            </CardHeader>
            <CardContent>
              <AgentDetailsForm
                agent={{
                  id: current.id,
                  name: current.name,
                  enabled: current.enabled,
                  suspended: current.suspendedAt !== null,
                  departmentId: current.department.id,
                }} departments={departments.data.items} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Configuration</CardTitle>
              <CardDescription>
                Saving creates version {current.currentConfig.version + 1}. Earlier versions are kept unchanged for audit and reproducibility.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <AgentConfigForm agent={current} />
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}
