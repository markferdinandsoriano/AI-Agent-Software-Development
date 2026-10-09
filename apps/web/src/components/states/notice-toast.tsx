'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { toast } from 'sonner';
import { noticeMessage } from '@/lib/notices';

/** Shows the success toast for a redirecting action (a toast fired in the action would be lost with the navigation), then clears the query. */
function Notice() {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const notice = params.get('notice');
  useEffect(() => {
    const message = noticeMessage(notice);
    if (!message || !notice) return;
    toast.success(message, { id: notice });
    router.replace(pathname, { scroll: false });
  }, [notice, pathname, router]);
  return null;
}

export { Notice as NoticeToast };
