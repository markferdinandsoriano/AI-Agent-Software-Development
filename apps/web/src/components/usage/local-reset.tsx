'use client';

import { useTimeZone } from '@/components/releases/local-time';
import { formatResetLocal } from '@/lib/usage/format';

/**
 * " (16:00 your time)" or " (Mon 16:00 your time)", appended after hydration (Phase 7 ux §0.3, Phase 6 §0.10): the line
 * grows only at its end. The weekday is dropped when the reset is on the reader's current local day.
 */
export function LocalReset({ iso }: { iso: string }) {
  const zone = useTimeZone();
  if (!zone) return null;
  return <span> ({formatResetLocal(iso, new Date(), zone)} your time)</span>;
}
