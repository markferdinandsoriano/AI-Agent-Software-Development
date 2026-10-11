import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  CHECK_LOG_CONTENT_TYPE,
  createBranchBodySchema,
  createBranchResponseSchema,
  githubPageQuerySchema,
  repositoryGitHubBranchListResponseSchema,
  repositorySummarySchema,
  setTargetBranchBodySchema,
  idParamsSchema,
  pullRequestDetailSchema,
  repositoryDetailQuerySchema,
  repositoryDetailSchema,
  repositoryListQuerySchema,
  repositoryListResponseSchema,
} from '@aico/shared';
import { githubLimit, proxyCharge } from '../../lib/github.ts';
import { requireOrg } from '../../plugins/auth.ts';
import { createRepositoryBranch, listRepositoryBranches, retryLink, setTargetBranch } from './github-link.ts';
import { getCheckRunLog, getPullRequest, getRepository, listRepositories } from './service.ts';

/**
 * Repositories (Phase 4): read-only for every member. Agent text, paths and logs are data, never markup. ADR 0019 adds
 * GitHub branches (read for every member, GitHub-proxied and limited per organization), branch creation, the target
 * branch and the link retry (ADMIN).
 */
export const repositoryRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get('/', { schema: { querystring: repositoryListQuerySchema, response: { 200: repositoryListResponseSchema } } }, async (request) =>
    listRepositories(prisma, requireOrg(request), request.query),
  );

  app.get(
    '/:id',
    { schema: { params: idParamsSchema, querystring: repositoryDetailQuerySchema, response: { 200: repositoryDetailSchema } } },
    async (request) => getRepository(prisma, requireOrg(request), request.params.id, request.query),
  );

  app.get(
    '/:id/branches',
    {
      schema: { params: idParamsSchema, querystring: githubPageQuerySchema, response: { 200: repositoryGitHubBranchListResponseSchema } },
      preHandler: githubLimit('proxy', 'VIEWER'),
    },
    async (request) => listRepositoryBranches(prisma, app.github, requireOrg(request), request.params.id, request.query.cursor, proxyCharge(app, request)),
  );

  app.post(
    '/:id/branches',
    { schema: { params: idParamsSchema, body: createBranchBodySchema, response: { 201: createBranchResponseSchema } } },
    async (request, reply) =>
      reply.status(201).send(await createRepositoryBranch(prisma, app.github, requireOrg(request, 'ADMIN'), request.params.id, request.body, request.ip)),
  );

  app.put(
    '/:id/target-branch',
    { schema: { params: idParamsSchema, body: setTargetBranchBodySchema, response: { 202: repositorySummarySchema } } },
    async (request, reply) =>
      reply
        .status(202)
        .send(await setTargetBranch(prisma, app.github, app.deps.env.WORKER_REPOSITORY_QUEUE, requireOrg(request, 'ADMIN'), request.params.id, request.body, request.ip)),
  );

  app.post('/:id/link/retry', { schema: { params: idParamsSchema, response: { 202: repositorySummarySchema } } }, async (request, reply) =>
    reply.status(202).send(await retryLink(prisma, app.deps.env.WORKER_REPOSITORY_QUEUE, requireOrg(request, 'ADMIN'), request.params.id, request.ip)),
  );
};

export const pullRequestRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;
  app.get('/:id', { schema: { params: idParamsSchema, response: { 200: pullRequestDetailSchema } } }, async (request) =>
    getPullRequest(prisma, requireOrg(request), request.params.id),
  );
};

export const checkRunRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, artifactStore } = app.deps;
  // Fixed headers: plain text, never sniffed, always a download, with a server-built name (REQ-27).
  app.get('/:id/log', { schema: { params: idParamsSchema } }, async (request, reply) => {
    const { bytes, filename } = await getCheckRunLog(prisma, artifactStore, request.log, requireOrg(request), request.params.id);
    return reply
      .header('content-type', CHECK_LOG_CONTENT_TYPE)
      .header('content-disposition', `attachment; filename="${filename}"`)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .send(bytes);
  });
};
