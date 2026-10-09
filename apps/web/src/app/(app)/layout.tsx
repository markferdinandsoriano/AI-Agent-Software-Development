import { redirect } from 'next/navigation';
import { type ReactNode, Suspense } from 'react';
import { AppShell } from '@/components/shell/app-shell';
import { ApiErrorState } from '@/components/states/api-error-state';
import { NoOrganization } from '@/components/states/no-organization';
import { NoticeToast } from '@/components/states/notice-toast';
import { homeGate } from '@/lib/home-gate';
import { getMe } from '@/lib/session';

/** Mounted once here so a `?notice=` toast fires on every branch of a redirect target, including errors and no-organization. */
function Notices() {
  return (
    <Suspense>
      <NoticeToast />
    </Suspense>
  );
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await getMe();
  const gate = homeGate(me);
  if (gate === 'sign-in') redirect('/login');
  if (!me.ok) {
    return (
      <>
        <Notices />
        <main id="main-content" tabIndex={-1} className="mx-auto max-w-lg px-4 py-24 outline-none">
          <ApiErrorState as="h1" error={me.error} />
        </main>
      </>
    );
  }
  if (!me.data.activeOrganization) {
    return (
      <>
        <Notices />
        <NoOrganization name={me.data.user.name} />
      </>
    );
  }
  return (
    <>
      <Notices />
      <AppShell me={me.data}>{children}</AppShell>
    </>
  );
}
