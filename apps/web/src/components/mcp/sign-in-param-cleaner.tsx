'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

/**
 * Drops `?signin=finishing` once sign-in is over (M-6), so a reload doesn't show "Finishing" forever. It is kept
 * through `connecting`, which directly follows the exchange, so the live region can still say "Signed in."
 */
export function SignInParamCleaner({ status }: { status: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const finishing = useSearchParams().get('signin') === 'finishing';
  useEffect(() => {
    if (finishing && status !== 'pending_auth' && status !== 'connecting') router.replace(pathname, { scroll: false });
  }, [finishing, status, router, pathname]);
  return null;
}
