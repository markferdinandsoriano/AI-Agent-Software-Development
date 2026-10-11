import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  CHECK_LOG_CONTENT_TYPE,
  idParamsSchema,
  pullRequestDetailSchema,
  repositoryDetailQuerySchema,
  repositoryDetailSchema,
  repositoryListQuerySchema,
  repositoryListResponseSchema,
} from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { getCheckRunLog, getPullRequest, getRepository, listRepositories } from './service.ts';

/** Repositories (Phase 4): read-only for every member. Agent text, paths and logs are data, never markup. */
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
