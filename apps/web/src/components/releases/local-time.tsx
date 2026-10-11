'use client';

import { useSyncExternalStore } from 'react';
import { formatLocalSlot, windowLocalRange } from '@/lib/releases/windows';
import type { ReleaseWindow } from '@aico/shared';

const noop = () => () => {};
/** True after hydration only: the server can't know the reader's zone, so the local part is appended afterwards. */
export function useHydrated(): boolean {
  return useSyncExternalStore(noop, () => true, () => false);
}

export function useTimeZone(): string | null {
  const hydrated = useHydrated();
  return hydrated ? Intl.DateTimeFormat().resolvedOptions().timeZone : null;
}

/** " (Tue 07:00 your time)" appended after mount (§0.10): the line grows at its end, nothing above it moves. */
export function LocalSlot({ iso }: { iso: string }) {
  const zone = useTimeZone();
  if (!zone) return null;
  return <span> ({formatLocalSlot(iso, zone)} your time)</span>;
}

/** " (Tue 06:00–10:00 your time)" for a stored window. */
export function LocalWindow({ window }: { window: ReleaseWindow }) {
  const zone = useTimeZone();
  if (!zone) return null;
  const range = windowLocalRange(window, zone);
  return range ? <span> ({range} your time)</span> : null;
}
