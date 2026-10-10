'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@aico/ui';
import { isActivePath, NAV_ITEMS } from '@/lib/navigation';

export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Main">
      <ul className="grid gap-0.5">
        {NAV_ITEMS.map((item) => {
          const active = isActivePath(pathname, item.href);
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? 'page' : undefined}
                // One string, so browsers don't insert a space before the comma between separately positioned spans.
                aria-label={item.availableInPhase !== null ? `${item.label}, available in Phase ${item.availableInPhase}` : undefined}
                className={cn(
                  'flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  active ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                <Icon aria-hidden="true" className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.availableInPhase !== null ? (
                  <span aria-hidden="true" className="text-[11px] text-muted-foreground">
                    Phase {item.availableInPhase}
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
