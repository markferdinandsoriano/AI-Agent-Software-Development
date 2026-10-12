import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  createImportBodySchema,
  createMcpConnectionBodySchema,
  enqueueResponseSchema,
  externalBoardListResponseSchema,
  externalBoardsQuerySchema,
  externalItemListResponseSchema,
  externalItemsQuerySchema,
  idParamsSchema,
  importPreviewResponseSchema,
  mcpConnectionDetailSchema,
  mcpConnectionListResponseSchema,
  mcpOauthCallbackBodySchema,
  mcpOauthCallbackResponseSchema,
  mcpToolDetailSchema,
  mcpToolParamsSchema,
  previewImportBodySchema,
  projectDetailSchema,
  requestItemDetailsBodySchema,
  updateMcpConnectionBodySchema,
} from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { listBoards, listItems, requestItemDetails, syncBoard } from './boards.ts';
import { integrationsContextOf } from './common.ts';
import {
  completeOauthCallback,
  createConnection,
  deleteConnection,
  getTool,
  listConnections,
  loadConnectionDetail,
  reauthorizeConnection,
  testConnection,
  updateConnection,
} from './connections.ts';
import { createImport, previewImport } from './imports.ts';

/** ADR 0019: /mcp-connections. Reads: any member; mutations: ADMIN+ (REQ-39). */
export const mcpConnectionRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, env } = app.deps;
  const context = integrationsContextOf(env);

  app.get('/', { schema: { response: { 200: mcpConnectionListResponseSchema } } }, async (request) =>
    listConnections(prisma, requireOrg(request), context),
  );

  app.post('/', { schema: { body: createMcpConnectionBodySchema, response: { 201: mcpConnectionDetailSchema } } }, async (request, reply) =>
    reply.status(201).send(await createConnection(prisma, requireOrg(request, 'ADMIN'), context, request.body, request.ip)),
  );

  // C-4: POST (CSRF-checked), called server-side by the web's /mcp/oauth/callback route handler. A static path, so it
  // never matches `/:id`.
  app.post(
    '/oauth/callback',
    { schema: { body: mcpOauthCallbackBodySchema, response: { 200: mcpOauthCallbackResponseSchema } } },
    async (request) => completeOauthCallback(prisma, requireOrg(request, 'ADMIN'), context, request.body),
  );

  app.get('/:id', { schema: { params: idParamsSchema, response: { 200: mcpConnectionDetailSchema } } }, async (request) =>
    loadConnectionDetail(prisma, requireOrg(request), request.params.id),
  );

  // C-30: one tool with its full description and input schema (the detail lists summaries only).
  app.get('/:id/tools/:toolId', { schema: { params: mcpToolParamsSchema, response: { 200: mcpToolDetailSchema } } }, async (request) =>
    getTool(prisma, requireOrg(request), request.params.id, request.params.toolId),
  );

  app.patch(
    '/:id',
    { schema: { params: idParamsSchema, body: updateMcpConnectionBodySchema, response: { 200: mcpConnectionDetailSchema } } },
    async (request) => updateConnection(prisma, requireOrg(request, 'ADMIN'), context, request.params.id, request.body, request.ip),
  );

  app.post('/:id/test', { schema: { params: idParamsSchema, response: { 202: enqueueResponseSchema } } }, async (request, reply) =>
    reply.status(202).send(await testConnection(prisma, requireOrg(request, 'ADMIN'), context, request.params.id, request.ip)),
  );

  app.post('/:id/reauthorize', { schema: { params: idParamsSchema, response: { 202: enqueueResponseSchema } } }, async (request, reply) =>
    reply.status(202).send(await reauthorizeConnection(prisma, requireOrg(request, 'ADMIN'), context, request.params.id, request.ip)),
  );

  app.delete('/:id', { schema: { params: idParamsSchema } }, async (request, reply) => {
    await deleteConnection(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.ip);
    return reply.status(204).send();
  });
};

/** ADR 0019: /external-boards (snapshots; GETs never enqueue, C-29). */
export const externalBoardRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, env } = app.deps;
  const context = integrationsContextOf(env);

  app.get('/', { schema: { querystring: externalBoardsQuerySchema, response: { 200: externalBoardListResponseSchema } } }, async (request) =>
    listBoards(prisma, requireOrg(request), request.query.connectionId),
  );

  app.get(
    '/:id/items',
    { schema: { params: idParamsSchema, querystring: externalItemsQuerySchema, response: { 200: externalItemListResponseSchema } } },
    async (request) => listItems(prisma, requireOrg(request), request.params.id, request.query),
  );

  app.post('/:id/sync', { schema: { params: idParamsSchema, response: { 202: enqueueResponseSchema } } }, async (request, reply) =>
    reply.status(202).send(await syncBoard(prisma, requireOrg(request, 'ADMIN'), context, request.params.id, request.ip)),
  );

  // Amendment 2: the Review step asks for the selected tickets' descriptions.
  app.post(
    '/:id/details',
    { schema: { params: idParamsSchema, body: requestItemDetailsBodySchema, response: { 202: enqueueResponseSchema } } },
    async (request, reply) =>
      reply.status(202).send(await requestItemDetails(prisma, requireOrg(request, 'ADMIN'), context, request.params.id, request.body, request.ip)),
  );
};

/** ADR 0019: /imports — a selection of tickets becomes one new project. */
export const importRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.post('/preview', { schema: { body: previewImportBodySchema, response: { 200: importPreviewResponseSchema } } }, async (request) =>
    previewImport(prisma, requireOrg(request, 'ADMIN'), request.body),
  );

  app.post('/', { schema: { body: createImportBodySchema, response: { 200: projectDetailSchema, 201: projectDetailSchema } } }, async (request, reply) => {
    const { status, project } = await createImport(prisma, requireOrg(request, 'ADMIN'), request.body, request.ip);
    return reply.status(status).send(project);
  });
};
