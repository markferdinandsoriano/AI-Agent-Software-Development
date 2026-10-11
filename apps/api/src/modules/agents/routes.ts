import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  agentConfigVersionSchema,
  agentListQuerySchema,
  agentListResponseSchema,
  agentSchema,
  configVersionInputSchema,
  configVersionListResponseSchema,
  createAgentBodySchema,
  idParamsSchema,
  updateAgentBodySchema,
} from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import {
  archiveAgent,
  createAgent,
  createConfigVersion,
  getAgent,
  listAgents,
  listConfigVersions,
  updateAgent,
} from './service.ts';

export const agentRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get('/', { schema: { querystring: agentListQuerySchema, response: { 200: agentListResponseSchema } } }, async (request) =>
    listAgents(prisma, requireOrg(request), request.query),
  );

  app.post('/', { schema: { body: createAgentBodySchema, response: { 201: agentSchema } } }, async (request, reply) =>
    reply.status(201).send(await createAgent(prisma, requireOrg(request, 'ADMIN'), request.body, request.ip)),
  );

  app.get('/:id', { schema: { params: idParamsSchema, response: { 200: agentSchema } } }, async (request) =>
    getAgent(prisma, requireOrg(request), request.params.id),
  );

  app.patch(
    '/:id',
    { schema: { params: idParamsSchema, body: updateAgentBodySchema, response: { 200: agentSchema } } },
    async (request) => updateAgent(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.body, request.ip),
  );

  app.delete('/:id', { schema: { params: idParamsSchema } }, async (request, reply) => {
    await archiveAgent(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.ip);
    return reply.status(204).send();
  });

  app.get(
    '/:id/config-versions',
    { schema: { params: idParamsSchema, response: { 200: configVersionListResponseSchema } } },
    async (request) => ({ items: await listConfigVersions(prisma, requireOrg(request), request.params.id) }),
  );

  app.post(
    '/:id/config-versions',
    { schema: { params: idParamsSchema, body: configVersionInputSchema, response: { 201: agentConfigVersionSchema } } },
    async (request, reply) =>
      reply
        .status(201)
        .send(await createConfigVersion(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.body, request.ip)),
  );
};
