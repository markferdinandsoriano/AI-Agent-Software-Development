import type { ReactNode } from 'react';
import type { Me } from '@aico/shared';
import { Suspense } from 'react';
import { MobileNav } from './mobile-nav';
import { OrgSwitcher } from './org-switcher';
import { RouteFocus } from './route-focus';
import { SidebarNav } from './sidebar-nav';
import { ThemeToggle } from './theme-toggle';
import { UserMenu } from './user-menu';

export function AppShell({ me, pendingApprovals = null, children }: { me: Me; pendingApprovals?: number | null; children: ReactNode }) {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15rem_1fr]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-card focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <aside className="hidden border-r border-border px-3 py-4 lg:block">
        <p className="mb-4 px-2.5 text-sm font-semibold tracking-tight">AI Company</p>
        <SidebarNav pendingApprovals={pendingApprovals} />
      </aside>
      <div className="flex min-w-0 flex-col">
        <header className="flex h-14 items-center gap-2 border-b border-border px-4">
          <MobileNav pendingApprovals={pendingApprovals} />
          <div className="min-w-0 flex-1">
            <OrgSwitcher me={me} />
          </div>
          <ThemeToggle />
          <UserMenu me={me} />
        </header>
        <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 outline-none sm:px-6">
          <Suspense>
            <RouteFocus />
          </Suspense>
          {children}
        </main>
      </div>
    </div>
  );
}
