'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@aico/ui';

const TABS = [
  { href: '/settings/members', label: 'Members', manageOnly: false },
  { href: '/settings/invitations', label: 'Invitations', manageOnly: true },
  { href: '/settings/audit-log', label: 'Audit log', manageOnly: false },
  // Phase 7 ux §5.1: plan approval moved off the retired Budget page; every role reads it.
  { href: '/settings/plans', label: 'Plans', manageOnly: false },
  // Phase 5 ux §11.1: every role reads the quality policy (U-11).
  { href: '/settings/quality', label: 'Quality', manageOnly: false },
  // Phase 6 ux §14.1: two tabs, audited separately; every role reads them (V-22).
  { href: '/settings/release', label: 'Release', manageOnly: false },
  { href: '/settings/scheduling', label: 'Scheduling', manageOnly: false },
  // GitHub connection ux §2: every role reads the connection status (REQ-43).
  { href: '/settings/integrations', label: 'Integrations', manageOnly: false },
];

/** Viewers cannot manage invitations, so their tab is hidden. */
export function SettingsTabs({ canManage }: { canManage: boolean }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Settings" className="mb-6 border-b border-border">
      {/* Seven tabs don't fit a phone's width: they wrap onto a second row instead of scrolling sideways (SC 1.4.10). */}
      <ul className="-mb-px flex flex-wrap gap-x-4">
        {TABS.filter((tab) => canManage || !tab.manageOnly).map((tab) => {
          const active = pathname === tab.href;
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'inline-block whitespace-nowrap border-b-2 px-1 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  active ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
