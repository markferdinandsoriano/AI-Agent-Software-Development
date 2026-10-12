import { type ArtifactReader, ArtifactStoreError } from '@aico/artifact-store';
import type { PrismaClient } from '@aico/database';
import { qaReviewOutputSchema, type ReviewDetail, reviewFindingDefectSchema, securityReviewOutputSchema, type SeverityCounts } from '@aico/shared';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { AppError, notFound } from '../../lib/errors.ts';
import type { OrgContext } from '../../plugins/auth.ts';

/** The stored review document (written by the worker): the validated output and the finding → defect map. */
const storedDocumentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('security'), output: securityReviewOutputSchema, findingDefects: z.array(reviewFindingDefectSchema) }),
  z.object({ kind: z.literal('qa'), output: qaReviewOutputSchema, findingDefects: z.array(reviewFindingDefectSchema) }),
]);

const unavailable = () => new AppError(500, 'ARTIFACT_UNAVAILABLE', 'This review cannot be shown: its stored content is missing or failed its integrity check.');

/**
 * GET /reviews/:id (Phase 5, REQ-60): the review row plus its stored document, read through the verified store (sha256
 * and expected size); a missing, tampered or malformed object is never served (500 ARTIFACT_UNAVAILABLE). Skipped and
 * errored reviews have no document.
 */
export async function getReview(prisma: PrismaClient, store: ArtifactReader, log: FastifyBaseLogger, ctx: OrgContext, id: string): Promise<ReviewDetail> {
  const row = await prisma.pullRequestReview.findFirst({
    where: { id, organizationId: ctx.organizationId },
    include: {
      project: { select: { id: true, name: true } },
      pullRequest: { select: { id: true, number: true, task: { select: { id: true, title: true } } } },
      run: { select: { agent: { select: { id: true, name: true } } } },
    },
  });
  if (!row) throw notFound('Review');
  let document: ReviewDetail['document'] = null;
  let findingDefects: ReviewDetail['findingDefects'] = [];
  if (row.documentKey && row.documentSha256 && row.documentSizeBytes !== null) {
    try {
      const bytes = await store.get(row.documentKey, row.documentSha256, { expectedSize: row.documentSizeBytes });
      const parsed = storedDocumentSchema.safeParse(JSON.parse(bytes.toString('utf8')));
      if (!parsed.success || parsed.data.kind !== row.kind) throw new Error('malformed review document');
      document = parsed.data.kind === 'security' ? { kind: 'security', content: parsed.data.output } : { kind: 'qa', content: parsed.data.output };
      findingDefects = parsed.data.findingDefects;
    } catch (error) {
      log.error({ reviewId: row.id, organizationId: ctx.organizationId, code: error instanceof ArtifactStoreError ? error.code : 'parse' }, 'Review document unavailable');
      throw unavailable();
    }
  }
  return {
    id: row.id,
    pullRequestId: row.pullRequestId,
    kind: row.kind,
    round: row.round,
    headSha: row.headSha,
    verdict: row.verdict,
    counts: row.counts as SeverityCounts,
    summary: row.summary,
    skipReason: row.skipReason,
    runId: row.runId,
    agent: row.run?.agent ?? null,
    hasDocument: row.documentKey !== null,
    createdAt: row.createdAt.toISOString(),
    project: row.project,
    pullRequest: { id: row.pullRequest.id, number: row.pullRequest.number },
    task: row.pullRequest.task,
    document,
    findingDefects,
  };
}
