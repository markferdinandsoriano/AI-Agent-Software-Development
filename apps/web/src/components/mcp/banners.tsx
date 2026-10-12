'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { Alert, Button } from '@aico/ui';

/** Focuses the page's h1 (made programmatically focusable), e.g. after dismissing a banner. */
export function focusPageHeading(): void {
  const heading = document.querySelector<HTMLElement>('#main-content h1') ?? document.querySelector<HTMLElement>('h1');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus();
}

/**
 * `/mcp?oauth=failed` (§5.6): the result of the person's own sign-in, arriving by redirect, so it takes focus on load.
 * It shows no detail the API didn't give (C-5). Dismiss drops `oauth` from the URL and focuses the h1.
 */
export function SignInFailedBanner() {
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <Alert ref={ref} variant="destructive" tabIndex={-1} title="Sign-in didn’t finish" className="outline-none focus-visible:outline-2 focus-visible:outline-ring">
      <p>
        Nothing was connected. This happens when the sign-in link was used after 10 minutes, was opened while signed in as someone else or in another
        organization, was already used, or access was denied on the provider’s page. Open the server and choose Sign in again.
      </p>
      <Button
        variant="outline"
        size="sm"
        className="mt-2"
        onClick={() => {
          router.replace(pathname);
          focusPageHeading();
        }}
      >
        Dismiss
      </Button>
    </Alert>
  );
}
