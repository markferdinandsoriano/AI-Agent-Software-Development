import { githubRepositoryBranchListResponseSchema, githubRepositoryIdSchema } from '@aico/shared';
import { githubProxyRead, notFound, pageCursor } from '@/lib/github/read-proxy';

export const dynamic = 'force-dynamic';

/** The link dialog's existing-branch select (ux §4.3, field 3b). */
export async function GET(request: Request, { params }: { params: Promise<{ githubRepositoryId: string }> }) {
  const id = githubRepositoryIdSchema.safeParse((await params).githubRepositoryId);
  if (!id.success) return notFound();
  const cursor = pageCursor(request);
  return githubProxyRead(`/api/v1/github/repositories/${id.data}/branches${cursor ? `?cursor=${cursor}` : ''}`, githubRepositoryBranchListResponseSchema);
}
