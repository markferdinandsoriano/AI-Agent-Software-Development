import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { usageQuerySchema, usageResponseSchema, usageSubscriptionsResponseSchema } from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { getSubscriptions, getUsage } from './service.ts';

export const usageRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;
  app.get('/', { schema: { querystring: usageQuerySchema, response: { 200: usageResponseSchema } } }, async (request) =>
    getUsage(prisma, requireOrg(request), request.query),
  );
  // Phase 7 (REQ-36): the host's subscription windows, Owners and Admins only (a Viewer gets 403).
  app.get('/subscriptions', { schema: { response: { 200: usageSubscriptionsResponseSchema } } }, async (request) =>
    getSubscriptions(prisma, requireOrg(request, 'ADMIN')),
  );
};
