'use client';

import { useEffect, useState } from 'react';
import {
  type ActivitySnapshot,
  type ApprovalsSnapshot,
  type BoardSnapshot,
  type BudgetSnapshot,
  describeActivityChanges,
  describeApprovalChanges,
  describeBoardChanges,
  describeBudgetChanges,
} from '@/lib/live/announcements';
import { describeStatusChanges, type StatusSnapshot } from '@/lib/projects/announce';
import { useLiveConnection, useLiveEvents } from './live-events';

/** Cleared afterwards so a screen reader user moving through the page doesn't find a stale message. */
export const MESSAGE_CLEAR_MS = 5000;
export const STOPPED_MESSAGE = 'Updates stopped: the page couldn’t refresh.';
export const FALLBACK_MESSAGE = 'Live updates are unavailable. The page refreshes every 10 seconds.';
export const RESTORED_MESSAGE = 'Live updates restored.';

export type LiveRegionProps =
  | { scope: 'project'; projectId: string; snapshot: StatusSnapshot | null }
  | { scope: 'tasks'; snapshot: BoardSnapshot | null }
  | { scope: 'activity'; snapshot: ActivitySnapshot | null }
  | { scope: 'approvals'; snapshot: ApprovalsSnapshot | null }
  | { scope: 'budget'; snapshot: BudgetSnapshot | null };

function describe(props: LiveRegionProps, previous: unknown): string {
  if (!previous || !props.snapshot) return '';
  switch (props.scope) {
    case 'project':
      return describeStatusChanges(previous as StatusSnapshot, props.snapshot);
    case 'tasks':
      return describeBoardChanges(previous as BoardSnapshot, props.snapshot);
    case 'activity':
      return describeActivityChanges(previous as ActivitySnapshot, props.snapshot);
    case 'approvals':
      return describeApprovalChanges(previous as ApprovalsSnapshot, props.snapshot);
    case 'budget':
      return describeBudgetChanges(previous as BudgetSnapshot, props.snapshot);
  }
}

/**
 * A live page's single polite live region, and its live subscription. Pages render it as the first child of every
 * branch (including the error state, with `snapshot={null}`), so a refresh never remounts it. It announces only what
 * changed between two renders, once; never on first render, and never costs, tokens or times.
 */
export function LiveRegion(props: LiveRegionProps) {
  useLiveEvents(props.scope, props.scope === 'project' ? { projectId: props.projectId } : {});
  const signature = JSON.stringify(props.snapshot);
  const [seen, setSeen] = useState({ signature, snapshot: props.snapshot as unknown });
  const [message, setMessage] = useState('');
  if (seen.signature !== signature) {
    setSeen({ signature, snapshot: props.snapshot });
    if (seen.snapshot && props.snapshot) {
      const changes = describe(props, seen.snapshot);
      if (changes) setMessage(changes);
    } else if (seen.snapshot && !props.snapshot && props.scope === 'project') {
      setMessage(STOPPED_MESSAGE);
    }
  }

  const { state } = useLiveConnection();
  const [seenState, setSeenState] = useState(state);
  if (seenState !== state) {
    setSeenState(state);
    if (state === 'fallback') setMessage(FALLBACK_MESSAGE);
    else if (state === 'live' && seenState === 'fallback') setMessage(RESTORED_MESSAGE);
  }

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), MESSAGE_CLEAR_MS);
    return () => clearTimeout(timer);
  }, [message]);

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {message}
    </div>
  );
}
