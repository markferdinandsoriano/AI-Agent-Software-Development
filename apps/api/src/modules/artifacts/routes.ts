import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  ARTIFACT_MARKDOWN_CONTENT_TYPE,
  artifactDetailSchema,
  artifactListQuerySchema,
  artifactListResponseSchema,
  artifactMarkdownFilename,
  idParamsSchema,
} from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { getArtifact, getArtifactMarkdown, listArtifacts } from './service.ts';

/** Artifacts (Phase 3): read-only for every member. Agent text is data; the Markdown export escapes all of it. */
export const artifactRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, artifactStore } = app.deps;

  app.get('/', { schema: { querystring: artifactListQuerySchema, response: { 200: artifactListResponseSchema } } }, async (request) =>
    listArtifacts(prisma, requireOrg(request), request.query),
  );

  app.get('/:id', { schema: { params: idParamsSchema, response: { 200: artifactDetailSchema } } }, async (request) =>
    getArtifact(prisma, artifactStore, request.log, requireOrg(request), request.params.id),
  );

  // Fixed headers only (A-9): the file name is built from the kind and version, never from agent text.
  app.get('/:id/markdown', { schema: { params: idParamsSchema } }, async (request, reply) => {
    const { markdown, kind, version } = await getArtifactMarkdown(prisma, artifactStore, request.log, requireOrg(request), request.params.id);
    return reply
      .header('content-type', ARTIFACT_MARKDOWN_CONTENT_TYPE)
      .header('content-disposition', `attachment; filename="${artifactMarkdownFilename(kind, version)}"`)
      .header('x-content-type-options', 'nosniff')
      .send(markdown);
  });
};
