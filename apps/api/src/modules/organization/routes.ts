import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { organizationSettingsSchema, updateOrganizationSettingsBodySchema } from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { getSettings, updateSettings } from './service.ts';

export const organizationRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get('/settings', { schema: { response: { 200: organizationSettingsSchema } } }, async (request) =>
    getSettings(prisma, requireOrg(request)),
  );

  app.patch(
    '/settings',
    { schema: { body: updateOrganizationSettingsBodySchema, response: { 200: organizationSettingsSchema } } },
    async (request) => updateSettings(prisma, requireOrg(request, 'OWNER'), request.body, request.ip),
  );
};
