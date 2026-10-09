import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  acceptInvitationBodySchema,
  acceptInvitationResponseSchema,
  createInvitationBodySchema,
  createInvitationResponseSchema,
  idParamsSchema,
  invitationListResponseSchema,
  invitationLookupResponseSchema,
  tokenParamsSchema,
} from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { setSessionCookie } from '../auth/cookies.ts';
import { acceptInvitation, createInvitation, listInvitations, lookupInvitation, revokeInvitation } from './service.ts';

export const invitationRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, env } = app.deps;
  const rateLimit = { max: env.AUTH_RATE_LIMIT_MAX, timeWindow: '1 minute' };

  app.get('/', { schema: { response: { 200: invitationListResponseSchema } } }, async (request) => ({
    items: await listInvitations(prisma, requireOrg(request, 'ADMIN')),
  }));

  app.post(
    '/',
    { schema: { body: createInvitationBodySchema, response: { 201: createInvitationResponseSchema } } },
    async (request, reply) =>
      reply.status(201).send(await createInvitation(prisma, requireOrg(request, 'ADMIN'), request.body, request.ip)),
  );

  app.delete('/:id', { schema: { params: idParamsSchema } }, async (request, reply) => {
    await revokeInvitation(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.ip);
    return reply.status(204).send();
  });

  app.get(
    '/lookup/:token',
    { config: { rateLimit }, schema: { params: tokenParamsSchema, response: { 200: invitationLookupResponseSchema } } },
    async (request) => lookupInvitation(prisma, request.params.token),
  );

  app.post(
    '/accept',
    { config: { rateLimit }, schema: { body: acceptInvitationBodySchema, response: { 200: acceptInvitationResponseSchema } } },
    async (request, reply) => {
      const result = await acceptInvitation(prisma, request.auth, request.body, request.ip);
      if (result.token) setSessionCookie(reply, env, result.token);
      return { organizationId: result.organizationId };
    },
  );
};
