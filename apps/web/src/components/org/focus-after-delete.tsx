'use client';

import { useEffect } from 'react';

let requestedAt = 0;
const FRESH_MS = 10_000;

/** Called when a delete leaves the organization with no departments. Only a recent request is honoured, so a stale one never moves focus on a later visit. */
export function requestMainFocus(): void {
  requestedAt = Date.now();
}

/** Withdraws a pending request (the view survived the delete and moves focus itself). */
export function cancelMainFocus(): void {
  requestedAt = 0;
}

/** True while a recent, unconsumed request exists (exposed for tests). */
export function hasPendingMainFocus(): boolean {
  return Date.now() - requestedAt <= FRESH_MS;
}

/** Render inside the empty state. If a delete just emptied the page, move focus to `<main>` so it is not left on `<body>`. */
export function FocusMainAfterDelete() {
  useEffect(() => {
    if (Date.now() - requestedAt > FRESH_MS) return;
    requestedAt = 0;
    document.getElementById('main-content')?.focus();
  }, []);
  return null;
}

let regionRequest: { label: string; at: number } | null = null;

/**
 * For a row whose own controls disappear after a successful action (member removed, invitation revoked): names the
 * table region that should receive focus once the row has unmounted. See `useFocusRegionOnUnmount`.
 */
export function requestRegionFocus(label: string): void {
  regionRequest = { label, at: Date.now() };
}

/** Focuses the requested table region (focusable, `tabIndex=0`) or `<main>`; true when a fresh request was consumed. */
export function consumeRegionFocus(): boolean {
  const request = regionRequest;
  regionRequest = null;
  if (!request || Date.now() - request.at > FRESH_MS) return false;
  const region = Array.from(document.querySelectorAll<HTMLElement>('[role="region"][aria-label]')).find(
    (element) => element.getAttribute('aria-label') === request.label,
  );
  (region ?? document.getElementById('main-content'))?.focus();
  return true;
}

/** Call in a row component: when it unmounts right after a successful action, focus moves to the table region instead of <body>. */
export function useFocusRegionOnUnmount(): void {
  useEffect(() => () => void consumeRegionFocus(), []);
}
