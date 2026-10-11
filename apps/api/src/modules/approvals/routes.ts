import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { approvalListQuerySchema, approvalListResponseSchema, approvalSchema, approveApprovalBodySchema, idParamsSchema, rejectApprovalBodySchema } from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { decide, listApprovals } from './service.ts';

export const approvalRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, env } = app.deps;
  const deploy = { deployQueue: env.WORKER_DEPLOY_QUEUE, maxRunningEnvironments: env.WORKER_MAX_RUNNING_ENVIRONMENTS };

  app.get('/', { schema: { querystring: approvalListQuerySchema, response: { 200: approvalListResponseSchema } } }, async (request) =>
    listApprovals(prisma, requireOrg(request), request.query),
  );

  // Phase 5: an optional body `{ reason? }`; required for quality gates (REQ-62).
  app.post('/:id/approve', { schema: { params: idParamsSchema, body: approveApprovalBodySchema, response: { 200: approvalSchema } } }, async (request) =>
    decide(prisma, requireOrg(request, 'ADMIN'), request.params.id, { decision: 'approve', ...(request.body?.reason ? { reason: request.body.reason } : {}) }, request.ip, deploy),
  );

  app.post(
    '/:id/reject',
    { schema: { params: idParamsSchema, body: rejectApprovalBodySchema, response: { 200: approvalSchema } } },
    async (request) => decide(prisma, requireOrg(request, 'ADMIN'), request.params.id, { decision: 'reject', reason: request.body.reason }, request.ip, deploy),
  );
};
