import { githubRepositoryListResponseSchema } from '@aico/shared';
import { githubProxyRead, pageCursor } from '@/lib/github/read-proxy';

export const dynamic = 'force-dynamic';

/** The link dialog's repository list (ux §4.3), one GitHub page at a time. */
export async function GET(request: Request) {
  const cursor = pageCursor(request);
  return githubProxyRead(`/api/v1/github/repositories${cursor ? `?cursor=${cursor}` : ''}`, githubRepositoryListResponseSchema);
}
