import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { overviewResponseSchema } from '@aico/shared';
import { auditActorInclude, toAuditLogEntry } from '../../lib/audit.ts';
import { requireOrg } from '../../plugins/auth.ts';

export const overviewRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get('/', { schema: { response: { 200: overviewResponseSchema } } }, async (request) => {
    const { organizationId, role } = requireOrg(request);
    const now = new Date();
    const [departments, agents, enabledAgents, members, pendingInvitations, recent] = await Promise.all([
      prisma.department.count({ where: { organizationId } }),
      prisma.agent.count({ where: { organizationId, archivedAt: null } }),
      prisma.agent.count({ where: { organizationId, enabled: true, archivedAt: null } }),
      prisma.membership.count({ where: { organizationId } }),
      prisma.invitation.count({
        where: { organizationId, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
      }),
      prisma.auditLog.findMany({
        where: { organizationId },
        include: auditActorInclude,
        orderBy: { id: 'desc' },
        take: 10,
      }),
    ]);
    return {
      counts: { departments, agents, enabledAgents, members, pendingInvitations },
      recentActivity: recent.map((row) => toAuditLogEntry(row, { redact: role === 'VIEWER' })),
    };
  });
};
