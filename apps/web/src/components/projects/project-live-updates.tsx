'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { describeStatusChanges, type StatusSnapshot } from '@/lib/projects/announce';

export const POLL_INTERVAL_MS = 3000;
const STOPPED_MESSAGE = 'Updates stopped: the page couldn’t refresh.';
/** Cleared afterwards so a screen reader user moving through the page doesn't find a stale message. */
export const MESSAGE_CLEAR_MS = 5000;

function signatureOf(snapshot: StatusSnapshot | null): string {
  return snapshot ? `${snapshot.project}|${snapshot.tasks.map((task) => `${task.id}:${task.status}`).join(',')}` : 'error';
}

/**
 * Polls the project page with `router.refresh()` while it is active, and owns the page's single polite live region.
 * The page renders it in the same position in every branch (including the error state, with `snapshot={null}`), so it
 * is never remounted by a refresh: its region and its memory of the previous statuses survive. Only status changes are
 * announced, never on first render; tokens, costs and times never are.
 */
export function ProjectLiveUpdates({ snapshot }: { snapshot: StatusSnapshot | null }) {
  const router = useRouter();
  const signature = signatureOf(snapshot);
  const [seen, setSeen] = useState({ signature, snapshot });
  const [message, setMessage] = useState('');
  if (seen.signature !== signature) {
    setSeen({ signature, snapshot });
    if (seen.snapshot && snapshot) {
      const changes = describeStatusChanges(seen.snapshot, snapshot);
      if (changes) setMessage(changes);
    } else if (seen.snapshot?.project === 'active' && !snapshot) {
      setMessage(STOPPED_MESSAGE);
    }
  }

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), MESSAGE_CLEAR_MS);
    return () => clearTimeout(timer);
  }, [message]);

  // Each refresh runs in a transition; the next one is scheduled only once it has finished, so a slow response never
  // stacks refreshes (the 3 s count starts when the previous refresh completes).
  const [refreshing, startRefresh] = useTransition();
  const active = snapshot?.project === 'active';
  useEffect(() => {
    if (!active || refreshing) return;
    const refresh = () =>
      startRefresh(async () => {
        await router.refresh();
      });
    // While the tab is hidden nothing is refreshed; becoming visible refreshes at once.
    const timer = setTimeout(() => {
      if (!document.hidden) refresh();
    }, POLL_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.hidden) return;
      clearTimeout(timer);
      refresh();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [active, refreshing, router]);

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {message}
    </div>
  );
}
