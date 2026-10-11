'use client';

import { useSyncExternalStore } from 'react';

/**
 * "Already queued" (REQ-43, AC-50): set when Test connection or a board refresh returns `{enqueued:false}`, keyed by
 * what was asked, and cleared by the next status change (the caller passes the status it was set under).
 */
const entries = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;
const emit = () => {
  version += 1;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function markAlreadyQueued(key: string, status: string): void {
  entries.set(key, status);
  emit();
}

export function clearAlreadyQueued(key: string): void {
  if (entries.delete(key)) emit();
}

/** True while the status is the one the "already queued" answer came under. */
export function useAlreadyQueued(key: string, status: string): boolean {
  useSyncExternalStore(subscribe, () => version, () => 0);
  return entries.get(key) === status;
}

export function AlreadyQueuedNote({ connectionId, status }: { connectionId: string; status: string }) {
  const queued = useAlreadyQueued(`test:${connectionId}`, status);
  return (
    <p role="status" className="text-sm text-muted-foreground empty:hidden">
      {queued ? 'Already queued: a check is waiting to run. This page updates when it finishes.' : ''}
    </p>
  );
}
