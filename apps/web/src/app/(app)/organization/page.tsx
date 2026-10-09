import type { Metadata } from 'next';
import Link from 'next/link';
import { Button } from '@aico/ui';
import { DepartmentDialog } from '@/components/org/department-dialog';
import { OrganizationView } from '@/components/org/organization-view';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { loadOrganization } from '@/lib/data/organization';
import { canManage } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Organization' };

export default async function OrganizationPage() {
  const [me, organization] = await Promise.all([getMe(), loadOrganization()]);
  if (!organization.ok) return <ApiErrorState as="h1" error={organization.error} />;
  const manage = me.ok && me.data.activeOrganization !== null && canManage(me.data.activeOrganization.role);
  const { departments, agents } = organization.data;
  const newDepartment = (
    <DepartmentDialog mode="create" departments={departments} trigger={<Button variant="outline">New department</Button>} />
  );

  return (
    <>
      <PageHeader
        title="Organization"
        description={`${departments.length} departments · ${agents.length} agents`}
        actions={
          manage ? (
            <>
              {newDepartment}
              <Button asChild>
                <Link href="/organization/agents/new">Register agent</Link>
              </Button>
            </>
          ) : null
        }
      />
      {departments.length === 0 ? (
        <EmptyState
          title="No departments yet"
          description="Departments group your AI agents, for example Engineering → Frontend Development."
          action={manage ? newDepartment : undefined}
        />
      ) : (
        <OrganizationView departments={departments} agents={agents} canManage={manage} />
      )}
    </>
  );
}
