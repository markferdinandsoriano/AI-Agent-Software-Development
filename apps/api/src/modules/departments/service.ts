import type { Prisma, PrismaClient } from '@aico/database';
import { AUDIT_ACTIONS, type CreateDepartmentBody, type Department, type UpdateDepartmentBody } from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { conflict, notFound } from '../../lib/errors.ts';
import { lockOrganization } from '../../lib/locks.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { wouldCreateCycle } from './tree.ts';

/** Loads each agent's archived state so active and archived agents are counted separately. */
const withAgentCount = { agents: { select: { archivedAt: true } } } as const;
type DepartmentRow = Prisma.DepartmentGetPayload<{ include: typeof withAgentCount }>;

function agentCounts(row: DepartmentRow): { agentCount: number; archivedAgentCount: number } {
  const archivedAgentCount = row.agents.filter((agent) => agent.archivedAt !== null).length;
  return { agentCount: row.agents.length - archivedAgentCount, archivedAgentCount };
}

function toDepartment(row: DepartmentRow): Department {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    parentDepartmentId: row.parentDepartmentId,
    ...agentCounts(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function findInOrg(db: Prisma.TransactionClient, ctx: OrgContext, id: string): Promise<DepartmentRow> {
  const row = await db.department.findFirst({ where: { id, organizationId: ctx.organizationId }, include: withAgentCount });
  if (!row) throw notFound('Department');
  return row;
}

async function assertParentExists(tx: Prisma.TransactionClient, ctx: OrgContext, parentId: string | null): Promise<void> {
  if (parentId === null) return;
  const parent = await tx.department.findFirst({
    where: { id: parentId, organizationId: ctx.organizationId },
    select: { id: true },
  });
  if (!parent) throw notFound('Parent department');
}

async function assertNameAvailable(
  tx: Prisma.TransactionClient,
  ctx: OrgContext,
  parentDepartmentId: string | null,
  name: string,
  excludeId?: string,
): Promise<void> {
  // Exact, case-insensitive comparison: LIKE/ILIKE would treat `_` and `%` in names as wildcards.
  const clash = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Department"
    WHERE "organizationId" = ${ctx.organizationId}::uuid
      AND "parentDepartmentId" IS NOT DISTINCT FROM ${parentDepartmentId}::uuid
      AND lower(name) = lower(${name})
      AND (${excludeId ?? null}::uuid IS NULL OR id <> ${excludeId ?? null}::uuid)
    LIMIT 1`;
  if (clash.length > 0) throw conflict('A department with this name already exists at this level.');
}

export async function listDepartments(prisma: PrismaClient, ctx: OrgContext): Promise<Department[]> {
  const rows = await prisma.department.findMany({
    where: { organizationId: ctx.organizationId },
    include: withAgentCount,
    orderBy: { id: 'asc' },
  });
  return rows.map(toDepartment);
}

export async function getDepartment(prisma: PrismaClient, ctx: OrgContext, id: string): Promise<Department> {
  return toDepartment(await findInOrg(prisma, ctx, id));
}

export async function createDepartment(
  prisma: PrismaClient,
  ctx: OrgContext,
  body: CreateDepartmentBody,
  ip: string | null,
): Promise<Department> {
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const parentDepartmentId = body.parentDepartmentId ?? null;
    await assertParentExists(tx, ctx, parentDepartmentId);
    await assertNameAvailable(tx, ctx, parentDepartmentId, body.name);
    const row = await tx.department.create({
      data: {
        organizationId: ctx.organizationId,
        name: body.name,
        description: body.description ?? null,
        parentDepartmentId,
      },
      include: withAgentCount,
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.DEPARTMENT_CREATED,
      targetType: 'department',
      targetId: row.id,
      metadata: { name: row.name, parentDepartmentId },
      ip,
    });
    return toDepartment(row);
  });
}

export async function updateDepartment(
  prisma: PrismaClient,
  ctx: OrgContext,
  id: string,
  body: UpdateDepartmentBody,
  ip: string | null,
): Promise<Department> {
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const current = await findInOrg(tx, ctx, id);
    const name = body.name ?? current.name;
    const parentDepartmentId = body.parentDepartmentId === undefined ? current.parentDepartmentId : body.parentDepartmentId;

    if (parentDepartmentId !== current.parentDepartmentId) {
      await assertParentExists(tx, ctx, parentDepartmentId);
      const all = await tx.department.findMany({
        where: { organizationId: ctx.organizationId },
        select: { id: true, parentDepartmentId: true },
      });
      if (wouldCreateCycle(all, id, parentDepartmentId)) {
        throw conflict('A department cannot be moved under itself or one of its sub-departments.');
      }
    }
    const changedFields: string[] = [];
    if (name !== current.name) changedFields.push('name');
    if (body.description !== undefined && body.description !== current.description) changedFields.push('description');
    if (parentDepartmentId !== current.parentDepartmentId) changedFields.push('parentDepartmentId');
    if (changedFields.length === 0) return toDepartment(current);

    await assertNameAvailable(tx, ctx, parentDepartmentId, name, id);

    const row = await tx.department.update({
      where: { id },
      data: {
        name,
        parentDepartmentId,
        ...(body.description === undefined ? {} : { description: body.description }),
      },
      include: withAgentCount,
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.DEPARTMENT_UPDATED,
      targetType: 'department',
      targetId: id,
      metadata: { changedFields },
      ip,
    });
    return toDepartment(row);
  });
}

export async function deleteDepartment(prisma: PrismaClient, ctx: OrgContext, id: string, ip: string | null): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const current = await findInOrg(tx, ctx, id);
    const childCount = await tx.department.count({ where: { parentDepartmentId: id, organizationId: ctx.organizationId } });
    const { agentCount, archivedAgentCount } = agentCounts(current);
    // Archived agents keep their department (their runs reference it), so they block deletion too.
    if (agentCount > 0 || archivedAgentCount > 0 || childCount > 0) {
      throw conflict('Move or delete this department’s agents and sub-departments first.', {
        agentCount,
        archivedAgentCount,
        childCount,
      });
    }
    await tx.department.delete({ where: { id } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.DEPARTMENT_DELETED,
      targetType: 'department',
      targetId: id,
      metadata: { name: current.name },
      ip,
    });
  });
}
