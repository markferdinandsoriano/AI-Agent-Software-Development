'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

/** Survives remounts (the app and auth layouts each mount their own instance), so a redirect between them still counts as a route change. */
let lastRoute: string | null = null;

/**
 * Moves focus to <main> after a client-side route change (WCAG 2.4.3), so it is never left on a link that scrolled
 * away or on <body>. Not applied on the first load, when the browser already starts at the top of the page, and
 * skipped when focus is already inside <main>. Action results that keep the URL are not route changes, so
 * ActionForm keeps owning focus for those. The one-shot `notice` query is ignored: clearing it is not a navigation.
 */
export function RouteFocus() {
  const pathname = usePathname();
  const params = new URLSearchParams(useSearchParams());
  params.delete('notice');
  const route = `${pathname}?${params.toString()}`;
  useEffect(() => {
    const previous = lastRoute;
    lastRoute = route;
    if (previous === null || previous === route) return;
    const main = document.getElementById('main-content');
    const active = document.activeElement;
    if (!main || (active && active !== document.body && active.isConnected && main.contains(active))) return;
    main.focus();
  }, [route]);
  return null;
}
