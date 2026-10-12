import type { ReactNode } from 'react';
import { SettingsTabs } from '@/components/settings/settings-tabs';
import { PageHeader } from '@/components/states/page-header';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const role = getActiveRole(await getMe());
  return (
    <>
      <PageHeader title="Settings" description="People, access, plan approval, the quality and release policies, scheduling, the GitHub connection, and the record of every change." />
      <SettingsTabs canManage={role !== undefined && canManage(role)} />
      {children}
    </>
  );
}
