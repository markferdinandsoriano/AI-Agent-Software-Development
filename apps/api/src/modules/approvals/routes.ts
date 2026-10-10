import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { approvalListQuerySchema, approvalListResponseSchema, approvalSchema, idParamsSchema, rejectApprovalBodySchema } from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { decide, listApprovals } from './service.ts';

export const approvalRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get('/', { schema: { querystring: approvalListQuerySchema, response: { 200: approvalListResponseSchema } } }, async (request) =>
    listApprovals(prisma, requireOrg(request), request.query),
  );

  app.post('/:id/approve', { schema: { params: idParamsSchema, response: { 200: approvalSchema } } }, async (request) =>
    decide(prisma, requireOrg(request, 'ADMIN'), request.params.id, { decision: 'approve' }, request.ip),
  );

  app.post(
    '/:id/reject',
    { schema: { params: idParamsSchema, body: rejectApprovalBodySchema, response: { 200: approvalSchema } } },
    async (request) => decide(prisma, requireOrg(request, 'ADMIN'), request.params.id, { decision: 'reject', reason: request.body.reason }, request.ip),
  );
};
