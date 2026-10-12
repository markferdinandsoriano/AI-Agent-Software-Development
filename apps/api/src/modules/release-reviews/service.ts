import { type ArtifactReader, ArtifactStoreError } from '@aico/artifact-store';
import type { PrismaClient } from '@aico/database';
import { qaReleaseVerificationOutputSchema, type ReleaseReviewDetail, securityReleaseReviewOutputSchema } from '@aico/shared';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { AppError, notFound } from '../../lib/errors.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { toReleaseReview } from '../releases/service.ts';

const findingDefectsSchema = z.array(z.object({ findingId: z.string(), defectId: z.uuid(), synthesized: z.boolean() })).max(500);
const documentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('security_readiness'), output: securityReleaseReviewOutputSchema, findingDefects: findingDefectsSchema }),
  z.object({ kind: z.literal('qa_verification'), output: qaReleaseVerificationOutputSchema, findingDefects: findingDefectsSchema }),
]);

/**
 * GET /release-reviews/:id (VIEWER, REQ-104): the row and its sha256-verified document (agent text: render as text).
 * Skipped or errored reviews have no document (null); a tampered or missing object → 500 ARTIFACT_UNAVAILABLE.
 */
export async function getReleaseReview(prisma: PrismaClient, store: ArtifactReader, log: FastifyBaseLogger, ctx: OrgContext, id: string): Promise<ReleaseReviewDetail> {
  const row = await prisma.releaseReview.findFirst({
    where: { id, organizationId: ctx.organizationId },
    include: {
      run: { select: { agent: { select: { id: true, name: true } } } },
      project: { select: { id: true, name: true } },
      release: { select: { id: true, version: true, candidate: true, tag: true } },
    },
  });
  if (!row) throw notFound('Release review');
  let document: ReleaseReviewDetail['document'] = null;
  let findingDefects: ReleaseReviewDetail['findingDefects'] = [];
  if (row.documentKey && row.documentSha256 && row.documentSizeBytes !== null) {
    try {
      const bytes = await store.get(row.documentKey, row.documentSha256, { expectedSize: row.documentSizeBytes });
      const parsed = documentSchema.parse(JSON.parse(bytes.toString('utf8')));
      document = parsed.kind === 'security_readiness' ? { kind: 'security_readiness', content: parsed.output } : { kind: 'qa_verification', content: parsed.output };
      findingDefects = parsed.findingDefects;
    } catch (error) {
      log.error({ releaseReviewId: row.id, organizationId: ctx.organizationId, code: error instanceof ArtifactStoreError ? error.code : 'unreadable' }, 'Release review document unavailable');
      throw new AppError(500, 'ARTIFACT_UNAVAILABLE', 'This review cannot be shown: its stored content is missing or failed its integrity check.');
    }
  }
  return { ...toReleaseReview(row), project: row.project, release: row.release, document, findingDefects };
}
