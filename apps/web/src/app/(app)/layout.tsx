import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/shell/app-shell';
import { ApiErrorState } from '@/components/states/api-error-state';
import { NoOrganization } from '@/components/states/no-organization';
import { homeGate, unavailableHeading } from '@/lib/home-gate';
import { getMe } from '@/lib/session';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await getMe();
  const gate = homeGate(me);
  if (gate === 'sign-in') redirect('/login');
  if (!me.ok) {
    return (
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-lg px-4 py-24 outline-none">
        <title>{`${unavailableHeading(me.error.code)} · AI Company`}</title>
        <ApiErrorState as="h1" error={me.error} />
      </main>
    );
  }
  if (!me.data.activeOrganization) return <NoOrganization name={me.data.user.name} />;
  return <AppShell me={me.data}>{children}</AppShell>;
}
