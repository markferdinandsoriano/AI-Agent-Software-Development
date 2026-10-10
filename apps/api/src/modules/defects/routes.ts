import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { defectDetailSchema, defectListQuerySchema, defectListResponseSchema, idParamsSchema, resolveDefectBodySchema } from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { getDefect, listDefects, resolve } from './service.ts';

/** Defects (Phase 5): every member reads; an Admin resolves non-blocking ones. */
export const defectRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get('/', { schema: { querystring: defectListQuerySchema, response: { 200: defectListResponseSchema } } }, async (request) =>
    listDefects(prisma, requireOrg(request), request.query),
  );

  app.get('/:id', { schema: { params: idParamsSchema, response: { 200: defectDetailSchema } } }, async (request) =>
    getDefect(prisma, requireOrg(request), request.params.id),
  );

  app.post(
    '/:id/resolution',
    { schema: { params: idParamsSchema, body: resolveDefectBodySchema, response: { 200: defectDetailSchema } } },
    async (request) => resolve(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.body, request.ip),
  );
};
