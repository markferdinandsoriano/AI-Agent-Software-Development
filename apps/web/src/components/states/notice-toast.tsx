'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { toast } from 'sonner';
import { isNoticeKey, noticeMessage, noticeTone } from '@/lib/notices';

/** Shows the toast for a redirecting action (a toast fired in the action would be lost with the navigation), then clears the query. */
function Notice() {
  const params = useSearchParams();
  const pathname = usePathname();
  const notice = params.get('notice');
  useEffect(() => {
    const message = noticeMessage(notice);
    if (!message || !isNoticeKey(notice)) return;
    if (noticeTone(notice) === 'error') toast.error(message, { id: notice });
    else toast.success(message, { id: notice });
    // Not router.replace: that would refetch the page just to drop the query.
    window.history.replaceState(null, '', pathname);
  }, [notice, pathname]);
  return null;
}

export { Notice as NoticeToast };
