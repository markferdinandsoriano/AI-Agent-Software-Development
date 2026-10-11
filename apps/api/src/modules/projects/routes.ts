import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  createProjectBodySchema,
  handoffListResponseSchema,
  idParamsSchema,
  paginationQuerySchema,
  projectDetailSchema,
  projectListResponseSchema,
  projectTaskParamsSchema,
  taskOutputResponseSchema,
} from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { listHandoffs } from './handoffs.ts';
import { controlProject, createProject, getProject, getTaskOutput, listProjects, type ProjectControl } from './service.ts';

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

  app.get('/:id/handoffs', { schema: { params: idParamsSchema, response: { 200: handoffListResponseSchema } } }, async (request) =>
    listHandoffs(prisma, requireOrg(request), request.params.id),
  );

  app.get(
    '/:id/tasks/:taskId/output',
    { schema: { params: projectTaskParamsSchema, response: { 200: taskOutputResponseSchema } } },
    async (request) => getTaskOutput(prisma, requireOrg(request), request.params.id, request.params.taskId),
  );

  for (const action of ['pause', 'resume', 'cancel'] as const satisfies readonly ProjectControl[]) {
    app.post(`/:id/${action}`, { schema: { params: idParamsSchema, response: { 200: projectDetailSchema } } }, async (request) =>
      controlProject(prisma, requireOrg(request, 'ADMIN'), request.params.id, action, request.ip),
    );
  }
};
