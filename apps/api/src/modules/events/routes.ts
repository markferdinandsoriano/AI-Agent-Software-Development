import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { AppError } from '../../lib/errors.ts';
import { requireOrg } from '../../plugins/auth.ts';

/**
 * GET /events/stream (VIEWER, REQ-27): Server-Sent Events for the session's active organization. Query parameters
 * are ignored; the organization never comes from the request.
 */
export const eventRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/stream', async (request, reply) => {
    const ctx = requireOrg(request);
    const hub = app.deps.events;
    if (!hub) throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Live updates are not available on this server.');
    const owner = { sessionId: ctx.sessionId, userId: ctx.userId, organizationId: ctx.organizationId };
    hub.admit(owner);
    reply.hijack();
    hub.open(owner, reply.raw);
  });
};
