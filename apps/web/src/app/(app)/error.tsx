'use client';

import { Button } from '@aico/ui';

export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div role="alert" className="grid justify-items-start gap-3 rounded-lg border border-border bg-card p-6">
      <h1 className="text-base font-semibold">This page failed to load</h1>
      <p className="text-sm text-muted-foreground">An unexpected error occurred while rendering. Try again.</p>
      <Button variant="outline" onClick={reset}>
        Try again
      </Button>
    </div>
  );
}
