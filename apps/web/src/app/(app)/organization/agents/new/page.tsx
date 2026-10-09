import type { Metadata } from 'next';
import { departmentListResponseSchema } from '@aico/shared';
import { Alert, Card, CardContent } from '@aico/ui';
import { CreateAgentForm } from '@/components/agents/create-agent-form';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { apiGet } from '@/lib/api/client';
import { canManage } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Register agent' };

export default async function NewAgentPage({ searchParams }: { searchParams: Promise<{ departmentId?: string | string[] }> }) {
  const [me, departments, query] = await Promise.all([getMe(), apiGet('/api/v1/departments', departmentListResponseSchema), searchParams]);
  if (!departments.ok) return <ApiErrorState as="h1" error={departments.error} />;
  const role = me.ok ? me.data.activeOrganization?.role : undefined;
  const items = departments.data.items;
  const requested = typeof query.departmentId === 'string' ? query.departmentId : '';

  return (
    <>
      <PageHeader title="Register agent" description="Each saved change creates a new immutable configuration version." />
      {!role || !canManage(role) ? (
        <Alert variant="warning" title="Not allowed">
          Only owners and admins can register agents.
        </Alert>
      ) : items.length === 0 ? (
        <EmptyState title="Create a department first" description="Every agent belongs to a department." />
      ) : (
        <Card>
          <CardContent className="pt-5">
            <CreateAgentForm departments={items} defaultDepartmentId={items.some((d) => d.id === requested) ? requested : (items[0]?.id ?? '')} />
          </CardContent>
        </Card>
      )}
    </>
  );
}
