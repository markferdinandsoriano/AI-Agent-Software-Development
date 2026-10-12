import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { idParamsSchema, releaseDetailSchema, releaseListQuerySchema, releaseListResponseSchema, releaseReportQuerySchema } from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { getRelease, getReleaseReport, listReleases } from './service.ts';

export const releaseRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, artifactStore } = app.deps;

  app.get('/', { schema: { querystring: releaseListQuerySchema, response: { 200: releaseListResponseSchema } } }, async (request) => listReleases(prisma, requireOrg(request), request.query));

  app.get('/:id', { schema: { params: idParamsSchema, response: { 200: releaseDetailSchema } } }, async (request) => getRelease(prisma, requireOrg(request), request.params.id));

  // Fixed headers (REQ-94): a download with a server-built name, never sniffed, sandboxed.
  app.get('/:id/report', { schema: { params: idParamsSchema, querystring: releaseReportQuerySchema } }, async (request, reply) => {
    const { body, contentType, filename } = await getReleaseReport(prisma, artifactStore, request.log, requireOrg(request), request.params.id, request.query);
    return reply
      .header('content-type', contentType)
      .header('content-disposition', `attachment; filename="${filename}"`)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .send(body);
  });
};
