import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { idParamsSchema, reviewDetailSchema } from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { getReview } from './service.ts';

/** Reviews (Phase 5): read-only for every member; documents served sha256-verified. */
export const reviewRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, artifactStore } = app.deps;
  app.get('/:id', { schema: { params: idParamsSchema, response: { 200: reviewDetailSchema } } }, async (request) =>
    getReview(prisma, artifactStore, request.log, requireOrg(request), request.params.id),
  );
};
