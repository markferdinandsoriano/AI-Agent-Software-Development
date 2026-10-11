'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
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
];

/** Viewers cannot manage invitations, so their tab is hidden. */
export function SettingsTabs({ canManage }: { canManage: boolean }) {
  const pathname = usePathname();
  const list = useRef<HTMLUListElement>(null);
  // Seven tabs overflow a phone's strip: bring the current one into view (Phase 7 ux §10), without moving focus.
  useEffect(() => {
    list.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [pathname]);
  return (
    <nav aria-label="Settings" className="mb-6 border-b border-border">
      <ul ref={list} className="-mb-px flex gap-4 overflow-x-auto">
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
