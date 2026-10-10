'use client';

import { useRouter } from 'next/navigation';
import { Button } from '@aico/ui';
import type { ApiError } from '@/lib/api/request';
import { unavailableHeading } from '@/lib/home-gate';

/** `as="h1"` is for pages where this is the only content, so the page still has exactly one h1. */
export function ApiErrorState({ error, title, as: Heading = 'h2' }: { error: ApiError; title?: string; as?: 'h1' | 'h2' | 'h3' }) {
  const router = useRouter();
  const unreachable = error.code === 'API_UNREACHABLE';
  const heading = !unreachable && title ? title : unavailableHeading(error.code);
  return (
    <div role="alert" className="grid justify-items-start gap-3 rounded-lg border border-border bg-card p-6">
      <Heading className="text-base font-semibold">{heading}</Heading>
      <p className="text-sm text-muted-foreground">
        {unreachable
          ? 'The dashboard is running, but the API server is not responding. Check that it is running, then try again.'
          : error.message}
      </p>
      <Button variant="outline" onClick={() => router.refresh()}>
        Try again
      </Button>
    </div>
  );
}
