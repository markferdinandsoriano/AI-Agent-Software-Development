import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  connectGitHubBodySchema,
  githubConnectionSchema,
  githubPageQuerySchema,
  githubRepositoryBranchListResponseSchema,
  githubRepositoryListResponseSchema,
  githubRepositoryParamsSchema,
  linkableProjectListResponseSchema,
} from '@aico/shared';
import { githubLimit, proxyCharge } from '../../lib/github.ts';
import { requireOrg } from '../../plugins/auth.ts';
import {
  connect,
  disconnect,
  getConnection,
  listGitHubRepositories,
  listGitHubRepositoryBranches,
  listLinkableProjects,
  verifyConnection,
} from './service.ts';

/**
 * GitHub connection (ADR 0019). Reads of the connection are for every member (token metadata for Owners and Admins
 * only); everything else needs ADMIN. GitHub-proxied reads share a per-organization limit (REQ-60).
 */
export const githubRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get('/connection', { schema: { response: { 200: githubConnectionSchema } } }, async (request) => getConnection(prisma, requireOrg(request)));

  app.put(
    '/connection',
    { schema: { body: connectGitHubBodySchema, response: { 200: githubConnectionSchema } }, preHandler: githubLimit('connect', 'ADMIN') },
    async (request) => connect(prisma, app.github, requireOrg(request, 'ADMIN'), request.body, request.ip),
  );

  // S6: a verify spends GitHub calls like a proxied read: the same per-organization limit.
  app.post('/connection/verify', { schema: { response: { 200: githubConnectionSchema } }, preHandler: githubLimit('proxy', 'ADMIN') }, async (request) =>
    verifyConnection(prisma, app.github, requireOrg(request, 'ADMIN'), request.ip, proxyCharge(app, request)),
  );

  app.delete('/connection', async (request, reply) => {
    await disconnect(prisma, requireOrg(request, 'ADMIN'), request.ip);
    return reply.status(204).send();
  });

  app.get(
    '/repositories',
    { schema: { querystring: githubPageQuerySchema, response: { 200: githubRepositoryListResponseSchema } }, preHandler: githubLimit('proxy', 'ADMIN') },
    async (request) => listGitHubRepositories(prisma, app.github, requireOrg(request, 'ADMIN'), request.query.cursor),
  );

  app.get(
    '/repositories/:githubRepositoryId/branches',
    {
      schema: { params: githubRepositoryParamsSchema, querystring: githubPageQuerySchema, response: { 200: githubRepositoryBranchListResponseSchema } },
      preHandler: githubLimit('proxy', 'ADMIN'),
    },
    async (request) =>
      listGitHubRepositoryBranches(prisma, app.github, requireOrg(request, 'ADMIN'), request.params.githubRepositoryId, request.query.cursor, proxyCharge(app, request)),
  );

  app.get('/linkable-projects', { schema: { response: { 200: linkableProjectListResponseSchema } } }, async (request) =>
    listLinkableProjects(prisma, requireOrg(request, 'ADMIN')),
  );
};
