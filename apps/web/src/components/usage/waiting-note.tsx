import Link from 'next/link';
import type { WaitingFor } from '@aico/shared';
import { waitingSentence } from '@/lib/usage/format';
import { LocalReset } from './local-reset';

/**
 * A queued task waiting for its provider's usage window (Phase 7 ux §7.1, every member): plain text, no role. Owners
 * and Admins get "See usage" (Viewers have no subscription cards to see). It disappears without a write once the
 * reset passes; the page schedules a refresh for that (ux §2.3).
 */
export function WaitingNote({ waitingFor, manage, now = new Date() }: { waitingFor: WaitingFor; manage: boolean; now?: Date }) {
  return (
    <p className="text-sm [overflow-wrap:anywhere]">
      {waitingSentence(waitingFor, now)}
      <LocalReset iso={waitingFor.resetsAt} />. It starts on its own after that.
      {manage ? (
        <>
          {' '}
          <Link href="/usage#subscriptions-heading" className="inline-block min-h-6 py-0.5 underline underline-offset-4">
            See usage
          </Link>
        </>
      ) : null}
    </p>
  );
}
