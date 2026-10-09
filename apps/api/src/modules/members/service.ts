import type { Prisma, PrismaClient } from '@aico/database';
import { AUDIT_ACTIONS, type Member, type MemberRole, type PaginationQuery } from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { conflict, forbidden, notFound } from '../../lib/errors.ts';
import { lockedActorRole, lockOrganization } from '../../lib/locks.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';

const withUser = { user: { select: { id: true, name: true, email: true } } } as const;
type MembershipRow = Prisma.MembershipGetPayload<{ include: typeof withUser }>;

function toMember(row: MembershipRow): Member {
  return {
    id: row.id,
    userId: row.user.id,
    name: row.user.name,
    email: row.user.email,
    role: row.role,
    joinedAt: row.createdAt.toISOString(),
  };
}

async function findMembership(tx: Prisma.TransactionClient, ctx: OrgContext, id: string): Promise<MembershipRow> {
  const row = await tx.membership.findFirst({ where: { id, organizationId: ctx.organizationId }, include: withUser });
  if (!row) throw notFound('Member');
  return row;
}

async function assertAnotherOwnerRemains(tx: Prisma.TransactionClient, ctx: OrgContext): Promise<void> {
  const owners = await tx.membership.count({ where: { organizationId: ctx.organizationId, role: 'OWNER' } });
  if (owners <= 1) throw conflict('An organization must keep at least one owner.');
}

const OWNER_ONLY = 'Only an owner can grant, revoke or remove the owner role.';

export async function listMembers(prisma: PrismaClient, ctx: OrgContext, query: PaginationQuery) {
  const rows = await prisma.membership.findMany({
    where: { organizationId: ctx.organizationId, ...(query.cursor ? { id: { gt: query.cursor } } : {}) },
    include: withUser,
    orderBy: { id: 'asc' },
    take: query.limit + 1,
  });
  const page = toPage(rows, query.limit);
  return { items: page.items.map(toMember), nextCursor: page.nextCursor };
}

export async function updateMemberRole(
  prisma: PrismaClient,
  ctx: OrgContext,
  id: string,
  role: MemberRole,
  ip: string | null,
): Promise<Member> {
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const actorRole = await lockedActorRole(tx, ctx);
    const target = await findMembership(tx, ctx, id);
    if ((target.role === 'OWNER' || role === 'OWNER') && actorRole !== 'OWNER') throw forbidden(OWNER_ONLY);
    if (target.role === 'OWNER' && role !== 'OWNER') await assertAnotherOwnerRemains(tx, ctx);
    if (target.role === role) return toMember(target);
    const row = await tx.membership.update({ where: { id }, data: { role }, include: withUser });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.MEMBER_ROLE_CHANGED,
      targetType: 'membership',
      targetId: id,
      metadata: { userId: target.userId, from: target.role, to: role },
      ip,
    });
    return toMember(row);
  });
}

export async function removeMember(prisma: PrismaClient, ctx: OrgContext, id: string, ip: string | null): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const actorRole = await lockedActorRole(tx, ctx);
    const target = await findMembership(tx, ctx, id);
    if (target.role === 'OWNER') {
      if (actorRole !== 'OWNER') throw forbidden(OWNER_ONLY);
      await assertAnotherOwnerRemains(tx, ctx);
    }
    await tx.membership.delete({ where: { id } });
    const now = new Date();
    const pending = await tx.invitation.findMany({
      where: {
        organizationId: ctx.organizationId,
        invitedById: target.userId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      select: { id: true, email: true },
    });
    for (const invitation of pending) {
      await tx.invitation.update({ where: { id: invitation.id }, data: { revokedAt: now } });
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: AUDIT_ACTIONS.INVITATION_REVOKED,
        targetType: 'invitation',
        targetId: invitation.id,
        metadata: { email: invitation.email, superseded: false },
        ip,
      });
    }
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.MEMBER_REMOVED,
      targetType: 'membership',
      targetId: id,
      metadata: { userId: target.userId, email: target.user.email, role: target.role },
      ip,
    });
  });
}
