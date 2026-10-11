import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  createProjectBodySchema,
  idParamsSchema,
  paginationQuerySchema,
  projectDetailSchema,
  projectListResponseSchema,
} from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { createProject, getProject, listProjects } from './service.ts';

export const projectRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get(
    '/',
    { schema: { querystring: paginationQuerySchema, response: { 200: projectListResponseSchema } } },
    async (request) => listProjects(prisma, requireOrg(request), request.query),
  );

  app.post('/', { schema: { body: createProjectBodySchema, response: { 201: projectDetailSchema } } }, async (request, reply) =>
    reply.status(201).send(await createProject(prisma, requireOrg(request, 'ADMIN'), request.body, request.ip)),
  );

  app.get('/:id', { schema: { params: idParamsSchema, response: { 200: projectDetailSchema } } }, async (request) =>
    getProject(prisma, requireOrg(request), request.params.id),
  );
};
