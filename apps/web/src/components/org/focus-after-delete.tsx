'use client';

import { useEffect } from 'react';

let requestedAt = 0;
const FRESH_MS = 10_000;

/** Called when a delete succeeds. Only a recent request is honoured, so a stale one never moves focus on a later visit. */
export function requestMainFocus(): void {
  requestedAt = Date.now();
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
