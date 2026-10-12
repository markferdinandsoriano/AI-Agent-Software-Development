'use client';

import { useRouter } from 'next/navigation';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState, useSyncExternalStore, useTransition } from 'react';
import { type LiveScope, type LiveTarget, liveFilter } from '@/lib/live/announcements';
import { LiveEventsController, type LiveSnapshot, type RefreshTiming } from '@/lib/live/controller';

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

/** How a page follows the stream: whether it polls while the stream is down, and an optional slower refresh. */
export interface LiveOptions {
  poll?: boolean;
  timing?: RefreshTiming | undefined;
}

/**
 * Subscribes the current page to the events that change what it shows. `poll` pages refresh every 10 s while the
 * stream is unavailable; the nav badge subscription does not. `timing` slows a costly page's refreshes.
 */
export function useLiveEvents(scope: LiveScope, options: LiveTarget & LiveOptions = {}): void {
  const controller = useContext(LiveContext);
  const { projectId, repositoryId, pullRequestId, taskIds, defectId, releaseId, environmentId, connectionId, boardId, poll = true, timing } = options;
  const debounceMs = timing?.debounceMs;
  const maxWaitMs = timing?.maxWaitMs;
  // The task ids arrive as a new array on each render; subscribe again only when their values change.
  const taskKey = taskIds?.join(',') ?? '';
  useEffect(() => {
    if (!controller) return;
    const target: LiveTarget = {
      ...(projectId ? { projectId } : {}),
      ...(repositoryId ? { repositoryId } : {}),
      ...(pullRequestId ? { pullRequestId } : {}),
      ...(taskKey ? { taskIds: taskKey.split(',') } : {}),
      ...(defectId ? { defectId } : {}),
      ...(releaseId ? { releaseId } : {}),
      ...(environmentId ? { environmentId } : {}),
      ...(connectionId ? { connectionId } : {}),
      ...(boardId ? { boardId } : {}),
    };
    return controller.subscribe({
      matches: liveFilter(scope, target),
      poll,
      ...(debounceMs !== undefined && maxWaitMs !== undefined ? { timing: { debounceMs, maxWaitMs } } : {}),
    });
  }, [controller, scope, projectId, repositoryId, pullRequestId, taskKey, defectId, releaseId, environmentId, connectionId, boardId, poll, debounceMs, maxWaitMs]);
}

/** Renders nothing; keeps the layout (the Approvals nav badge) current on `approval.status`. */
export function NavLiveSubscription() {
  useLiveEvents('nav', { poll: false });
  return null;
}

/** A reset refresh is scheduled only for times within this horizon (Phase 7 ux §2.3, V-2). */
export const RESET_REFRESH_HORIZON_MS = 24 * 3_600_000;

/**
 * One `router.refresh()` at `at + offsetMs` (Phase 7 ux §2.3): no live event is sent when a usage window resets, so a
 * page showing a reset time schedules its own refresh. Only for times in the next 24 h; a hidden tab is marked dirty
 * and refreshes when it becomes visible (the controller's rule). `at` null schedules nothing.
 */
export function useRefreshAt(at: string | null, offsetMs: number): void {
  const controller = useContext(LiveContext);
  useEffect(() => {
    if (!controller || !at) return;
    const delay = Date.parse(at) + offsetMs - Date.now();
    if (!(delay >= 0) || delay > RESET_REFRESH_HORIZON_MS) return;
    const timer = setTimeout(() => controller.requestRefresh(), delay);
    return () => clearTimeout(timer);
  }, [controller, at, offsetMs]);
}

/** `useRefreshAt` for Server Component pages. */
export function RefreshAt({ at, offsetMs }: { at: string | null; offsetMs: number }) {
  useRefreshAt(at, offsetMs);
  return null;
}
