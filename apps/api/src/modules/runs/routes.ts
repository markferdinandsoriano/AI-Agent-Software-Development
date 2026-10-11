import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { idParamsSchema, runEventListResponseSchema, runListQuerySchema, runListResponseSchema } from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { listRunEvents, listRuns } from './service.ts';

export const runRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get('/', { schema: { querystring: runListQuerySchema, response: { 200: runListResponseSchema } } }, async (request) =>
    listRuns(prisma, requireOrg(request), request.query),
  );

  app.get('/:id/events', { schema: { params: idParamsSchema, response: { 200: runEventListResponseSchema } } }, async (request) =>
    listRunEvents(prisma, requireOrg(request), request.params.id),
  );
};
