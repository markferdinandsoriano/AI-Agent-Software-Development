import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { auditLogListResponseSchema, paginationQuerySchema } from '@aico/shared';
import { auditActorInclude, toAuditLogEntry } from '../../lib/audit.ts';
import { toPage } from '../../lib/pagination.ts';
import { requireOrg } from '../../plugins/auth.ts';

export const auditRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get(
    '/',
    { schema: { querystring: paginationQuerySchema, response: { 200: auditLogListResponseSchema } } },
    async (request) => {
      const { organizationId, role } = requireOrg(request);
      const { cursor, limit } = request.query;
      const rows = await prisma.auditLog.findMany({
        where: { organizationId, ...(cursor ? { id: { lt: cursor } } : {}) },
        include: auditActorInclude,
        orderBy: { id: 'desc' },
        take: limit + 1,
      });
      const page = toPage(rows, limit);
      return { items: page.items.map((row) => toAuditLogEntry(row, { redact: role === 'VIEWER' })), nextCursor: page.nextCursor };
    },
  );
};
