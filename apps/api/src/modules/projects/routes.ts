import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  createProjectBodySchema,
  createReleaseResponseSchema,
  deploymentSchema,
  projectEnvironmentParamsSchema,
  requestDeploymentBodySchema,
  handoffListResponseSchema,
  idParamsSchema,
  linkRepositoryBodySchema,
  repositorySummarySchema,
  paginationQuerySchema,
  projectDetailSchema,
  projectListResponseSchema,
  projectTaskParamsSchema,
  taskOutputResponseSchema,
} from '@aico/shared';
import { deployContextOf } from '../../lib/deploy-context.ts';
import { requireOrg } from '../../plugins/auth.ts';
import { createDeployment } from '../deployments/service.ts';
import { createRelease } from '../releases/service.ts';
import { linkRepository, removeLink } from '../repositories/github-link.ts';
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

  // Phase 6 (REQ-19): the release task of a project that has none.
  app.post('/:id/releases', { schema: { params: idParamsSchema, response: { 201: createReleaseResponseSchema } } }, async (request, reply) =>
    reply.status(201).send(await createRelease(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.ip)),
  );

  // ADR 0020 (REQ-14, REQ-20): link an existing GitHub repository before the first coding run; remove a failed link.
  app.post(
    '/:id/repository/link',
    { schema: { params: idParamsSchema, body: linkRepositoryBodySchema, response: { 201: repositorySummarySchema } } },
    async (request, reply) =>
      reply
        .status(201)
        .send(await linkRepository(prisma, app.github, app.deps.env.WORKER_REPOSITORY_QUEUE, requireOrg(request, 'ADMIN'), request.params.id, request.body, request.ip)),
  );

  app.delete('/:id/repository/link', { schema: { params: idParamsSchema } }, async (request, reply) => {
    await removeLink(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.ip);
    return reply.status(204).send();
  });

  // Phase 6 (A-41): a deployment by environment name; the first one creates the environment.
  app.post(
    '/:id/environments/:name/deployments',
    { schema: { params: projectEnvironmentParamsSchema, body: requestDeploymentBodySchema, response: { 202: deploymentSchema } } },
    async (request, reply) => {
      const { env } = app.deps;
      const deployment = await createDeployment(
        prisma,
        requireOrg(request, 'ADMIN'),
        { projectId: request.params.id, name: request.params.name },
        request.body,
        request.ip,
        deployContextOf(env),
      );
      return reply.status(202).send(deployment);
    },
  );
};
