import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  idParamsSchema,
  memberListResponseSchema,
  memberSchema,
  paginationQuerySchema,
  updateMemberBodySchema,
} from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { listMembers, removeMember, updateMemberRole } from './service.ts';

export const memberRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get(
    '/',
    { schema: { querystring: paginationQuerySchema, response: { 200: memberListResponseSchema } } },
    async (request) => listMembers(prisma, requireOrg(request), request.query),
  );

  app.patch(
    '/:id',
    { schema: { params: idParamsSchema, body: updateMemberBodySchema, response: { 200: memberSchema } } },
    async (request) =>
      updateMemberRole(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.body.role, request.ip),
  );

  app.delete('/:id', { schema: { params: idParamsSchema } }, async (request, reply) => {
    await removeMember(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.ip);
    return reply.status(204).send();
  });
};
