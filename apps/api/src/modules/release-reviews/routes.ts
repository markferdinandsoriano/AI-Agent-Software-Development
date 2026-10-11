import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { idParamsSchema, releaseReviewDetailSchema } from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { getReleaseReview } from './service.ts';

export const releaseReviewRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, artifactStore } = app.deps;
  app.get('/:id', { schema: { params: idParamsSchema, response: { 200: releaseReviewDetailSchema } } }, async (request) =>
    getReleaseReview(prisma, artifactStore, request.log, requireOrg(request), request.params.id),
  );
};
