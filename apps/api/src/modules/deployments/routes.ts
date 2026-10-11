import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { deploymentSchema, idParamsSchema } from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { cancelDeploymentRequest, getDeployment, getDeploymentLog } from './service.ts';

export const deploymentRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, artifactStore } = app.deps;

  app.get('/:id', { schema: { params: idParamsSchema, response: { 200: deploymentSchema } } }, async (request) => getDeployment(prisma, requireOrg(request), request.params.id));

  // Fixed headers: plain text, never sniffed, always a download, with a server-built name (REQ-106).
  app.get('/:id/log', { schema: { params: idParamsSchema } }, async (request, reply) => {
    const { bytes, filename } = await getDeploymentLog(prisma, artifactStore, request.log, requireOrg(request), request.params.id);
    return reply
      .header('content-type', 'text/plain; charset=utf-8')
      .header('content-disposition', `attachment; filename="${filename}"`)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .send(bytes);
  });

  app.post('/:id/cancel', { schema: { params: idParamsSchema, response: { 200: deploymentSchema } } }, async (request) =>
    cancelDeploymentRequest(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.ip),
  );
};
