'use client';

import { useRouter } from 'next/navigation';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState, useSyncExternalStore, useTransition } from 'react';
import { type LiveScope, liveFilter } from '@/lib/live/announcements';
import { LiveEventsController, type LiveSnapshot } from '@/lib/live/controller';

export const LIVE_EVENTS_URL = '/api/events';

const LiveContext = createContext<LiveEventsController | null>(null);

/**
 * Mounted once in the app layout: one EventSource per tab, shared by every page (REQ-30). Pages subscribe with
 * `useLiveEvents`; a matching event re-renders the route from the server (debounced).
 */
export function LiveEventsProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const refresh = useRef(() => {});
  refresh.current = () => startTransition(() => router.refresh());
  const [controller] = useState(
    () =>
      new LiveEventsController({
        url: LIVE_EVENTS_URL,
        createEventSource: (url) => new EventSource(url),
        refresh: () => refresh.current(),
        isHidden: () => document.hidden,
      }),
  );
  useEffect(() => {
    controller.start();
    const onVisibilityChange = () => controller.handleVisibilityChange();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      controller.stop();
    };
  }, [controller]);
  return <LiveContext value={controller}>{children}</LiveContext>;
}

const OFFLINE: LiveSnapshot = { state: 'connecting', lastRefreshedAt: '' };
const noop = () => () => {};

/** The tab's connection state (`connecting`, `live`, `fallback`) and when it last refreshed. */
export function useLiveConnection(): LiveSnapshot {
  const controller = useContext(LiveContext);
  return useSyncExternalStore(
    controller?.onChange ?? noop,
    controller?.getSnapshot ?? (() => OFFLINE),
    () => OFFLINE,
  );
}

/**
 * Subscribes the current page to the events that change what it shows. `poll` pages refresh every 10 s while the
 * stream is unavailable; the nav badge subscription does not.
 */
export function useLiveEvents(scope: LiveScope, options: { projectId?: string; poll?: boolean } = {}): void {
  const controller = useContext(LiveContext);
  const { projectId, poll = true } = options;
  useEffect(() => {
    if (!controller) return;
    return controller.subscribe({ matches: liveFilter(scope, projectId), poll });
  }, [controller, scope, projectId, poll]);
}

/** Renders nothing; keeps the layout (the Approvals nav badge) current on `approval.status`. */
export function NavLiveSubscription() {
  useLiveEvents('nav', { poll: false });
  return null;
}
