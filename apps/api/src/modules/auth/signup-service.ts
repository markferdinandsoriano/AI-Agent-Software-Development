import { randomBytes } from 'node:crypto';
import type { Prisma, PrismaClient } from '@aico/database';
import { AUDIT_ACTIONS, DEFAULT_DEPARTMENT_TREE, type DepartmentTemplate, type SignupBody } from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { conflict } from '../../lib/errors.ts';
import { isUniqueConstraintError } from '../../lib/prisma-errors.ts';
import { hashPassword } from './password.ts';
import { createSession } from './session-service.ts';

export function slugify(name: string): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'org';
  return `${base}-${randomBytes(3).toString('hex')}`;
}

async function createDepartmentTree(
  tx: Prisma.TransactionClient,
  organizationId: string,
  nodes: readonly DepartmentTemplate[],
  parentDepartmentId: string | null,
): Promise<void> {
  for (const node of nodes) {
    const department = await tx.department.create({
      data: { organizationId, name: node.name, description: node.description, parentDepartmentId },
    });
    await createDepartmentTree(tx, organizationId, node.children ?? [], department.id);
  }
}

export async function provisionOrganization(
  tx: Prisma.TransactionClient,
  input: { name: string; ownerUserId: string; ip: string | null },
  makeSlug: (name: string) => string = slugify,
): Promise<{ id: string }> {
  const organization = await tx.organization.create({ data: { name: input.name, slug: makeSlug(input.name) } });
  await tx.membership.create({ data: { organizationId: organization.id, userId: input.ownerUserId, role: 'OWNER' } });
  await createDepartmentTree(tx, organization.id, DEFAULT_DEPARTMENT_TREE, null);
  await recordAudit(tx, {
    organizationId: organization.id,
    actorUserId: input.ownerUserId,
    action: AUDIT_ACTIONS.ORGANIZATION_CREATED,
    targetType: 'organization',
    targetId: organization.id,
    metadata: { name: organization.name },
    ip: input.ip,
  });
  return { id: organization.id };
}

const EMAIL_TAKEN = 'An account with this email already exists. Sign in instead.';

const MAX_SIGNUP_ATTEMPTS = 3;

export async function signUp(
  prisma: PrismaClient,
  body: SignupBody,
  ip: string | null,
  makeSlug: (name: string) => string = slugify,
): Promise<{ token: string }> {
  if (await prisma.user.findUnique({ where: { email: body.email }, select: { id: true } })) throw conflict(EMAIL_TAKEN);
  const passwordHash = await hashPassword(body.password);
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({ data: { email: body.email, name: body.name, passwordHash } });
        const organization = await provisionOrganization(
          tx,
          { name: body.organizationName, ownerUserId: user.id, ip },
          makeSlug,
        );
        const session = await createSession(tx, user.id, organization.id);
        await recordAudit(tx, {
          organizationId: organization.id,
          actorUserId: user.id,
          action: AUDIT_ACTIONS.USER_SIGNED_UP,
          targetType: 'user',
          targetId: user.id,
          ip,
        });
        return { token: session.token };
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      // The driver adapter reports no constraint target, so decide by re-querying: a taken email is final,
      // anything else is treated as a slug collision and retried with a fresh slug.
      if (await prisma.user.findUnique({ where: { email: body.email }, select: { id: true } })) {
        throw conflict(EMAIL_TAKEN);
      }
      if (attempt >= MAX_SIGNUP_ATTEMPTS) throw error;
    }
  }
}
