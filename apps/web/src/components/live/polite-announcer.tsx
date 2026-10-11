'use client';

import { useEffect, useSyncExternalStore } from 'react';

/**
 * One app-wide polite status region for messages whose control disappears with the revalidated page (a deploy request
 * replaces the header actions, a cancelled request removes its section). Mounted once in the app layout; cleared after
 * a few seconds so a screen reader user doesn't find a stale message later.
 */
let message = '';
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

export function announcePolite(next: string): void {
  message = next;
  emit();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const ANNOUNCER_CLEAR_MS = 5000;

export function PoliteAnnouncer() {
  const current = useSyncExternalStore(subscribe, () => message, () => '');
  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(() => announcePolite(''), ANNOUNCER_CLEAR_MS);
    return () => clearTimeout(timer);
  }, [current]);
  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="polite-announcer">
      {current}
    </div>
  );
}
