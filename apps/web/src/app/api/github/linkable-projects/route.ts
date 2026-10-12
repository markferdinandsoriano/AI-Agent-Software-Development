import { linkableProjectListResponseSchema } from '@aico/shared';
import { githubProxyRead } from '@/lib/github/read-proxy';

export const dynamic = 'force-dynamic';

/** The link dialog's project select (ux §4.3, field 1). */
export async function GET() {
  return githubProxyRead('/api/v1/github/linkable-projects', linkableProjectListResponseSchema);
}
