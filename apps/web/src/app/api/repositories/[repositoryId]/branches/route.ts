import { z } from 'zod';
import { repositoryGitHubBranchListResponseSchema } from '@aico/shared';
import { githubProxyRead, notFound, pageCursor } from '@/lib/github/read-proxy';

export const dynamic = 'force-dynamic';

/** "Load more branches" in the New branch dialog (ux §8.1). */
export async function GET(request: Request, { params }: { params: Promise<{ repositoryId: string }> }) {
  const id = z.uuid().safeParse((await params).repositoryId);
  if (!id.success) return notFound();
  const cursor = pageCursor(request);
  return githubProxyRead(`/api/v1/repositories/${id.data}/branches${cursor ? `?cursor=${cursor}` : ''}`, repositoryGitHubBranchListResponseSchema);
}
