'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { describeStatusChanges, type StatusSnapshot } from '@/lib/projects/announce';

export const POLL_INTERVAL_MS = 3000;
const STOPPED_MESSAGE = 'Updates stopped: the page couldn’t refresh.';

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

  const active = snapshot?.project === 'active';
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(tick, POLL_INTERVAL_MS);
    };
    // While the tab is hidden nothing is scheduled; becoming visible refreshes at once and restarts the cycle.
    function tick() {
      if (document.hidden) return;
      router.refresh();
      schedule();
    }
    const onVisibilityChange = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      router.refresh();
      schedule();
    };
    schedule();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [active, router]);

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {message}
    </div>
  );
}
