import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { idParamsSchema, retryTaskResponseSchema, taskListQuerySchema, taskListResponseSchema } from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { listTasks, retry } from './service.ts';

export const taskRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, env } = app.deps;

  app.get('/', { schema: { querystring: taskListQuerySchema, response: { 200: taskListResponseSchema } } }, async (request) =>
    listTasks(prisma, requireOrg(request), request.query),
  );

  app.post('/:id/retry', { schema: { params: idParamsSchema, response: { 200: retryTaskResponseSchema } } }, async (request) =>
    retry(prisma, requireOrg(request, 'ADMIN'), request.params.id, {
      defaultDailyLimitUsd: env.WORKER_DEFAULT_DAILY_LIMIT_USD,
      ip: request.ip,
    }),
  );
};
