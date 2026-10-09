import type { Prisma, PrismaClient } from '@aico/database';
import type { Me, MembershipSummary } from '@aico/shared';
import { generateToken, hashToken } from './tokens.ts';

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_REFRESH_INTERVAL_MS = 60 * 60 * 1000;
export const SESSION_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
/** Absolute lifetime: no session outlives this, however recently it was used. */
export const SESSION_ABSOLUTE_LIFETIME_MS = SESSION_COOKIE_MAX_AGE_SECONDS * 1000;

export interface ResolvedSession {
  sessionId: string;
  user: { id: string; email: string; name: string };
  activeMembership: MembershipSummary | null;
  memberships: MembershipSummary[];
}

export async function createSession(
  db: Prisma.TransactionClient,
  userId: string,
  activeOrganizationId: string | null,
  now = new Date(),
): Promise<{ token: string; sessionId: string }> {
  const token = generateToken();
  const session = await db.session.create({
    data: {
      tokenHash: hashToken(token),
      userId,
      activeOrganizationId,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
      lastUsedAt: now,
    },
  });
  return { token, sessionId: session.id };
}

export async function resolveSession(db: PrismaClient, token: string, now = new Date()): Promise<ResolvedSession | null> {
  const session = await db.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: {
      user: {
        include: { memberships: { include: { organization: true }, orderBy: { createdAt: 'asc' } } },
      },
    },
  });
  if (!session || session.revokedAt !== null || session.expiresAt <= now) return null;
  const absoluteExpiry = new Date(session.createdAt.getTime() + SESSION_ABSOLUTE_LIFETIME_MS);
  if (absoluteExpiry <= now) return null;

  const memberships: MembershipSummary[] = session.user.memberships.map((membership) => ({
    organizationId: membership.organizationId,
    organizationName: membership.organization.name,
    organizationSlug: membership.organization.slug,
    role: membership.role,
  }));
  // If the user lost access to the active organization, fall back to their oldest remaining membership.
  const activeMembership =
    memberships.find((m) => m.organizationId === session.activeOrganizationId) ?? memberships[0] ?? null;

  const updates: Prisma.SessionUncheckedUpdateInput = {};
  if ((activeMembership?.organizationId ?? null) !== session.activeOrganizationId) {
    updates.activeOrganizationId = activeMembership?.organizationId ?? null;
  }
  if (now.getTime() - session.lastUsedAt.getTime() >= SESSION_REFRESH_INTERVAL_MS) {
    updates.lastUsedAt = now;
    updates.expiresAt = new Date(Math.min(now.getTime() + SESSION_TTL_MS, absoluteExpiry.getTime()));
  }
  if (Object.keys(updates).length > 0) await db.session.update({ where: { id: session.id }, data: updates });

  return {
    sessionId: session.id,
    user: { id: session.user.id, email: session.user.email, name: session.user.name },
    activeMembership,
    memberships,
  };
}

/** Returns false when the session was already revoked or removed (e.g. concurrently). */
export async function revokeSession(db: Prisma.TransactionClient, sessionId: string): Promise<boolean> {
  const { count } = await db.session.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date() } });
  return count > 0;
}

export function toMe(session: ResolvedSession): Me {
  return { user: session.user, activeOrganization: session.activeMembership, memberships: session.memberships };
}
