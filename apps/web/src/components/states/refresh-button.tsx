'use client';

import { useRouter } from 'next/navigation';
import { Button } from '@aico/ui';

/** "Try again": re-renders the route from the server (a fresh API read). */
export function RefreshButton({ children = 'Try again' }: { children?: string }) {
  const router = useRouter();
  return (
    <Button variant="outline" className="w-fit" onClick={() => router.refresh()}>
      {children}
    </Button>
  );
}
