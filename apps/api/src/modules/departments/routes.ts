import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  createDepartmentBodySchema,
  departmentListResponseSchema,
  departmentSchema,
  idParamsSchema,
  updateDepartmentBodySchema,
} from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { createDepartment, deleteDepartment, getDepartment, listDepartments, updateDepartment } from './service.ts';

export const departmentRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get('/', { schema: { response: { 200: departmentListResponseSchema } } }, async (request) => ({
    items: await listDepartments(prisma, requireOrg(request)),
  }));

  app.post(
    '/',
    { schema: { body: createDepartmentBodySchema, response: { 201: departmentSchema } } },
    async (request, reply) =>
      reply.status(201).send(await createDepartment(prisma, requireOrg(request, 'ADMIN'), request.body, request.ip)),
  );

  app.get('/:id', { schema: { params: idParamsSchema, response: { 200: departmentSchema } } }, async (request) =>
    getDepartment(prisma, requireOrg(request), request.params.id),
  );

  app.patch(
    '/:id',
    { schema: { params: idParamsSchema, body: updateDepartmentBodySchema, response: { 200: departmentSchema } } },
    async (request) => updateDepartment(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.body, request.ip),
  );

  app.delete('/:id', { schema: { params: idParamsSchema } }, async (request, reply) => {
    await deleteDepartment(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.ip);
    return reply.status(204).send();
  });
};
