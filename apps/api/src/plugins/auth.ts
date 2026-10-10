import type { FastifyInstance, FastifyRequest } from 'fastify';
import { hasAtLeastRole, type MemberRole } from '@aico/shared';
import { AppError, forbidden, unauthenticated } from '../lib/errors.ts';
import { type ResolvedSession, resolveSession } from '../modules/auth/session-service.ts';

declare module 'fastify' {
  interface FastifyRequest {
    auth: ResolvedSession | null;
  }
}

export interface OrgContext {
  userId: string;
  organizationId: string;
  role: MemberRole;
  sessionId: string;
}

export function registerAuth(app: FastifyInstance): void {
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (request) => {
    const token = request.cookies[app.deps.env.SESSION_COOKIE_NAME];
    request.auth = token ? await resolveSession(app.deps.prisma, token) : null;
  });
}

export function requireUser(request: FastifyRequest): ResolvedSession {
  if (!request.auth) throw unauthenticated();
  return request.auth;
}

/** The single authorization entry point for organization-scoped routes. */
export function requireOrg(request: FastifyRequest, minimumRole: MemberRole = 'VIEWER'): OrgContext {
  const session = requireUser(request);
  const active = session.activeMembership;
  if (!active) throw new AppError(403, 'NO_ORGANIZATION', 'You are not a member of any organization.');
  if (!hasAtLeastRole(active.role, minimumRole)) throw forbidden();
  return {
    userId: session.user.id,
    organizationId: active.organizationId,
    role: active.role,
    sessionId: session.sessionId,
  };
}
