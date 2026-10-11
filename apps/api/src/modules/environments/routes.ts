import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { deploymentSchema, environmentDetailQuerySchema, environmentDetailSchema, environmentListQuerySchema, environmentListResponseSchema, idParamsSchema, requestDeploymentBodySchema } from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { createDeployment } from '../deployments/service.ts';
import { getEnvironment, listEnvironments } from './service.ts';

export const environmentRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, env } = app.deps;
  const deploy = { deployQueue: env.WORKER_DEPLOY_QUEUE, maxRunningEnvironments: env.WORKER_MAX_RUNNING_ENVIRONMENTS };

  app.get('/', { schema: { querystring: environmentListQuerySchema, response: { 200: environmentListResponseSchema } } }, async (request) =>
    listEnvironments(prisma, requireOrg(request), request.query, env.WORKER_MAX_RUNNING_ENVIRONMENTS),
  );

  app.get('/:id', { schema: { params: idParamsSchema, querystring: environmentDetailQuerySchema, response: { 200: environmentDetailSchema } } }, async (request) =>
    getEnvironment(prisma, requireOrg(request), request.params.id, request.query),
  );

  // REQ-72, REQ-77: ADMIN; a production deploy also needs the policy's approver role (checked by the control, 403).
  app.post('/:id/deployments', { schema: { params: idParamsSchema, body: requestDeploymentBodySchema, response: { 202: deploymentSchema } } }, async (request, reply) => {
    const deployment = await createDeployment(prisma, requireOrg(request, 'ADMIN'), { environmentId: request.params.id }, request.body, request.ip, deploy);
    return reply.status(202).send(deployment);
  });
};
