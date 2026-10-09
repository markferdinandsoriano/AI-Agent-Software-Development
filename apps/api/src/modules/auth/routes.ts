import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  AUDIT_ACTIONS,
  loginBodySchema,
  meResponseSchema,
  signupBodySchema,
  switchOrganizationBodySchema,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { notFound, unauthenticated } from '../../lib/errors.ts';
import { requireUser } from '../../plugins/auth.ts';
import { clearSessionCookie, setSessionCookie } from './cookies.ts';
import { logIn } from './login-service.ts';
import { resolveSession, revokeSession, toMe } from './session-service.ts';
import { signUp } from './signup-service.ts';

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, env } = app.deps;
  const rateLimit = { max: env.AUTH_RATE_LIMIT_MAX, timeWindow: '1 minute' };

  async function meFor(token: string) {
    const session = await resolveSession(prisma, token);
    if (!session) throw unauthenticated();
    return toMe(session);
  }

  app.post(
    '/signup',
    { config: { rateLimit }, schema: { body: signupBodySchema, response: { 201: meResponseSchema } } },
    async (request, reply) => {
      const { token } = await signUp(prisma, request.body, request.ip);
      setSessionCookie(reply, env, token);
      return reply.status(201).send(await meFor(token));
    },
  );

  app.post(
    '/login',
    { config: { rateLimit }, schema: { body: loginBodySchema, response: { 200: meResponseSchema } } },
    async (request, reply) => {
      const result = await logIn(prisma, request.body, request.ip);
      if (!result) throw unauthenticated('Incorrect email or password.');
      setSessionCookie(reply, env, result.token);
      return meFor(result.token);
    },
  );

  app.post('/logout', async (request, reply) => {
    const session = requireUser(request);
    await prisma.$transaction(async (tx) => {
      await revokeSession(tx, session.sessionId);
      if (session.activeMembership) {
        await recordAudit(tx, {
          organizationId: session.activeMembership.organizationId,
          actorUserId: session.user.id,
          action: AUDIT_ACTIONS.USER_LOGGED_OUT,
          targetType: 'session',
          targetId: session.sessionId,
          ip: request.ip,
        });
      }
    });
    clearSessionCookie(reply, env);
    return reply.status(204).send();
  });

  app.get('/me', { schema: { response: { 200: meResponseSchema } } }, async (request) => toMe(requireUser(request)));

  app.post(
    '/switch-organization',
    { schema: { body: switchOrganizationBodySchema, response: { 200: meResponseSchema } } },
    async (request) => {
      const session = requireUser(request);
      const target = session.memberships.find((m) => m.organizationId === request.body.organizationId);
      if (!target) throw notFound('Organization');
      await prisma.$transaction(async (tx) => {
        await tx.session.update({ where: { id: session.sessionId }, data: { activeOrganizationId: target.organizationId } });
        await recordAudit(tx, {
          organizationId: target.organizationId,
          actorUserId: session.user.id,
          action: AUDIT_ACTIONS.SESSION_ORGANIZATION_SWITCHED,
          targetType: 'session',
          targetId: session.sessionId,
          ip: request.ip,
        });
      });
      return toMe({ ...session, activeMembership: target });
    },
  );
};
