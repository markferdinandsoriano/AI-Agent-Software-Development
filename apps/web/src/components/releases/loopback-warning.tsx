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

/**
 * The 127.0.0.1 warning (Phase 6 ux §3, A-32): browser-only, after hydration, on pages that render an environment
 * link. Announced once as a status message; no dismiss, it disappears on the localhost origin. Kept self-contained so
 * it can be softened or dropped in one place when environments move to their own `*.localhost` host names.
 */
export function LoopbackWarning() {
  const hydrated = useHydrated();
  if (!hydrated || !LOOPBACK_HOSTS.has(window.location.hostname)) return null;
  return (
    <Alert variant="warning" title="Open this dashboard at localhost, not 127.0.0.1">
      Apps on staging and production are served from 127.0.0.1. While this dashboard is open on 127.0.0.1 too, your browser treats them as the same site,
      so an app could receive requests carrying your dashboard session (the platform strips that cookie before the app sees it). Use the localhost address
      to keep them apart.{' '}
      <a href={localhostHref(window.location)} className="inline-block py-0.5 font-medium underline underline-offset-4">
        Open this page on localhost
      </a>
    </Alert>
  );
}
