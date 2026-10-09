import type { Invitation as InvitationRow, Prisma, PrismaClient } from '@aico/database';
import {
  type AcceptInvitationBody,
  AUDIT_ACTIONS,
  type CreateInvitationBody,
  type Invitation,
  type InvitationLookup,
  INVITATION_LIST_CAP,
  type InvitationStatus,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.ts';
import { lockedActorRole, lockOrganization } from '../../lib/locks.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { hashPassword } from '../auth/password.ts';
import { createSession, type ResolvedSession } from '../auth/session-service.ts';
import { generateToken, hashToken } from '../auth/tokens.ts';

export const INVITATION_TTL_MS = 72 * 60 * 60 * 1000;

const withInviter = { invitedBy: { select: { id: true, name: true } } } as const;
type InvitationWithInviter = Prisma.InvitationGetPayload<{ include: typeof withInviter }>;

export function invitationStatus(
  row: Pick<InvitationRow, 'acceptedAt' | 'revokedAt' | 'expiresAt'>,
  now = new Date(),
): InvitationStatus {
  if (row.acceptedAt) return 'ACCEPTED';
  if (row.revokedAt) return 'REVOKED';
  if (row.expiresAt <= now) return 'EXPIRED';
  return 'PENDING';
}

function toInvitation(row: InvitationWithInviter): Invitation {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status: invitationStatus(row),
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    invitedBy: row.invitedBy,
  };
}

const OWNER_INVITE_ONLY = 'Only an owner can invite or revoke an owner invitation.';
const loginRequired = () =>
  new AppError(401, 'LOGIN_REQUIRED', 'An account already exists for this email. Sign in to accept the invitation.');
const invalidInvitation = () => new AppError(410, 'INVITATION_INVALID', 'This invitation is no longer valid.');

export async function listInvitations(prisma: PrismaClient, ctx: OrgContext): Promise<Invitation[]> {
  const rows = await prisma.invitation.findMany({
    where: { organizationId: ctx.organizationId },
    include: withInviter,
    orderBy: { id: 'desc' },
    take: INVITATION_LIST_CAP,
  });
  return rows.map(toInvitation);
}

export async function createInvitation(
  prisma: PrismaClient,
  ctx: OrgContext,
  body: CreateInvitationBody,
  ip: string | null,
): Promise<{ invitation: Invitation; acceptPath: string }> {
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const actorRole = await lockedActorRole(tx, ctx);
    if (body.role === 'OWNER' && actorRole !== 'OWNER') throw forbidden(OWNER_INVITE_ONLY);
    const existingMember = await tx.membership.findFirst({
      where: { organizationId: ctx.organizationId, user: { email: body.email } },
      select: { id: true },
    });
    if (existingMember) throw conflict('This person is already a member of the organization.');

    const now = new Date();
    // A new invitation supersedes any pending one for the same email.
    const superseded = await tx.invitation.findMany({
      where: {
        organizationId: ctx.organizationId,
        email: body.email,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
      },
    });
    if (superseded.some((i) => i.role === 'OWNER') && actorRole !== 'OWNER') throw forbidden(OWNER_INVITE_ONLY);
    for (const old of superseded) {
      await tx.invitation.update({ where: { id: old.id }, data: { revokedAt: now } });
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: AUDIT_ACTIONS.INVITATION_REVOKED,
        targetType: 'invitation',
        targetId: old.id,
        metadata: { email: old.email, superseded: true },
        ip,
      });
    }
    const token = generateToken();
    const row = await tx.invitation.create({
      data: {
        organizationId: ctx.organizationId,
        email: body.email,
        role: body.role,
        tokenHash: hashToken(token),
        invitedById: ctx.userId,
        expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
      },
      include: withInviter,
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.INVITATION_CREATED,
      targetType: 'invitation',
      targetId: row.id,
      metadata: { email: row.email, role: row.role },
      ip,
    });
    return { invitation: toInvitation(row), acceptPath: `/invite/${token}` };
  });
}

export async function revokeInvitation(prisma: PrismaClient, ctx: OrgContext, id: string, ip: string | null): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const actorRole = await lockedActorRole(tx, ctx);
    const row = await tx.invitation.findFirst({ where: { id, organizationId: ctx.organizationId } });
    if (!row) throw notFound('Invitation');
    if (row.role === 'OWNER' && actorRole !== 'OWNER') throw forbidden(OWNER_INVITE_ONLY);
    if (invitationStatus(row) !== 'PENDING') throw conflict('Only pending invitations can be revoked.');
    await tx.invitation.update({ where: { id }, data: { revokedAt: new Date() } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.INVITATION_REVOKED,
      targetType: 'invitation',
      targetId: id,
      metadata: { email: row.email },
      ip,
    });
  });
}

export async function lookupInvitation(prisma: PrismaClient, token: string): Promise<InvitationLookup> {
  const row = await prisma.invitation.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { organization: { select: { name: true } } },
  });
  if (!row) throw notFound('Invitation');
  const account = await prisma.user.findUnique({ where: { email: row.email }, select: { id: true } });
  return {
    organizationName: row.organization.name,
    email: row.email,
    role: row.role,
    status: invitationStatus(row),
    accountExists: account !== null,
  };
}

/** Re-reads the invitation under the organization lock so racing accepts see each other's result. */
async function assertStillPending(tx: Prisma.TransactionClient, id: string): Promise<void> {
  const current = await tx.invitation.findUnique({ where: { id } });
  if (!current || invitationStatus(current) !== 'PENDING') throw invalidInvitation();
}

async function markAccepted(tx: Prisma.TransactionClient, id: string, userId: string): Promise<void> {
  const now = new Date();
  const result = await tx.invitation.updateMany({
    where: { id, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
    data: { acceptedAt: now, acceptedById: userId },
  });
  if (result.count !== 1) throw invalidInvitation();
}

export async function acceptInvitation(
  prisma: PrismaClient,
  session: ResolvedSession | null,
  body: AcceptInvitationBody,
  ip: string | null,
): Promise<{ organizationId: string; token: string | null }> {
  const invitation = await prisma.invitation.findUnique({ where: { tokenHash: hashToken(body.token) } });
  if (!invitation || invitationStatus(invitation) !== 'PENDING') throw invalidInvitation();
  const { organizationId } = invitation;

  const audit = (tx: Prisma.TransactionClient, userId: string) =>
    recordAudit(tx, {
      organizationId,
      actorUserId: userId,
      action: AUDIT_ACTIONS.INVITATION_ACCEPTED,
      targetType: 'invitation',
      targetId: invitation.id,
      metadata: { email: invitation.email, role: invitation.role },
      ip,
    });

  if (session) {
    if (session.user.email !== invitation.email) {
      throw new AppError(
        403,
        'INVITE_EMAIL_MISMATCH',
        `This invitation was sent to ${invitation.email}. Sign in with that account to accept it.`,
      );
    }
    if (session.memberships.some((m) => m.organizationId === organizationId)) {
      throw conflict('You are already a member of this organization.');
    }
    await prisma.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      await assertStillPending(tx, invitation.id);
      const alreadyMember = await tx.membership.findFirst({
        where: { organizationId, userId: session.user.id },
        select: { id: true },
      });
      if (alreadyMember) throw conflict('You are already a member of this organization.');
      await markAccepted(tx, invitation.id, session.user.id);
      await tx.membership.create({ data: { organizationId, userId: session.user.id, role: invitation.role } });
      await tx.session.update({ where: { id: session.sessionId }, data: { activeOrganizationId: organizationId } });
      await audit(tx, session.user.id);
    });
    return { organizationId, token: null };
  }

  if (await prisma.user.findUnique({ where: { email: invitation.email }, select: { id: true } })) {
    throw loginRequired();
  }
  if (!body.name || !body.password) throw badRequest('Name and password are required to create your account.');
  const passwordHash = await hashPassword(body.password);
  const { name } = body;

  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, organizationId);
    await assertStillPending(tx, invitation.id);
    if (await tx.user.findUnique({ where: { email: invitation.email }, select: { id: true } })) {
      throw loginRequired();
    }
    const user = await tx.user.create({ data: { email: invitation.email, name, passwordHash } });
    await markAccepted(tx, invitation.id, user.id);
    await tx.membership.create({ data: { organizationId, userId: user.id, role: invitation.role } });
    const created = await createSession(tx, user.id, organizationId);
    await audit(tx, user.id);
    return { organizationId, token: created.token };
  });
}
