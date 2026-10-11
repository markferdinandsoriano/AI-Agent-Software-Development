import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { usageQuerySchema, usageResponseSchema } from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { getUsage } from './service.ts';

export const usageRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, env } = app.deps;
  app.get('/', { schema: { querystring: usageQuerySchema, response: { 200: usageResponseSchema } } }, async (request) =>
    getUsage(prisma, requireOrg(request), request.query, { defaultDailyLimitUsd: env.WORKER_DEFAULT_DAILY_LIMIT_USD }),
  );
};
