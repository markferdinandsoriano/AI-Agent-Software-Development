'use client';

import { Alert } from '@aico/ui';
import { useHydrated } from './local-time';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', '::1']);

/** The same URL with the host name replaced by `localhost` (same port, path, query and hash; V-3). */
export function localhostHref(location: { href: string }): string {
  const url = new URL(location.href);
  url.hostname = 'localhost';
  return url.toString();
}

const hostOf = (url: string | null): string | null => {
  if (url === null) return null;
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};

/**
 * The 127.0.0.1 warning (Phase 6 ux §3, A-32, softened by V-26): browser-only, after hydration, and only when the
 * dashboard is open on a loopback address that an environment on this page is served from too (`urls`, the API's
 * `url` fields, never built here). Environments on their own `<env>.localhost` host names never share the dashboard's
 * host, so the warning stays away for them. No dismiss.
 *
 * A non-live `role="note"` (V-31), not the Alert's default `role="status"`: it is present from the page's first
 * client render, so it is page content a screen reader user reaches in reading order, not a status change; a live
 * region inserted with its content already in it isn't reliably announced anyway.
 */
export function LoopbackWarning({ urls }: { urls: readonly (string | null)[] }) {
  const hydrated = useHydrated();
  if (!hydrated) return null;
  const here = window.location.hostname;
  if (!LOOPBACK_HOSTS.has(here) || !urls.some((url) => hostOf(url) === here)) return null;
  return (
    <Alert variant="warning" role="note" title={`Open this dashboard at localhost, not ${here}`}>
      Apps on staging and production are served from {here}. While this dashboard is open on {here} too, your browser treats them as the same site, so an
      app could receive requests carrying your dashboard session (the platform strips that cookie before the app sees it). Use the localhost address to keep
      them apart.{' '}
      <a href={localhostHref(window.location)} className="inline-block py-0.5 font-medium underline underline-offset-4">
        Open this page on localhost
      </a>
    </Alert>
  );
}
