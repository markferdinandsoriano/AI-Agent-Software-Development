import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from './index.ts';
import { TEST_DATABASE_URL } from './testing.ts';

const prisma = createPrismaClient(TEST_DATABASE_URL);
afterAll(() => prisma.$disconnect());

async function createOrgAndUser() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({ data: { name: 'Org', slug: `org-${suffix}` } });
  const user = await prisma.user.create({
    data: { email: `user-${suffix}@example.com`, name: 'User', passwordHash: 'x' },
  });
  return { organization, user };
}

describe('database integrity', () => {
  it('rejects updates and deletes on AuditLog', async () => {
    const { organization } = await createOrgAndUser();
    const entry = await prisma.auditLog.create({
      data: { organizationId: organization.id, action: 'test', targetType: 'organization' },
    });
    await expect(prisma.auditLog.update({ where: { id: entry.id }, data: { action: 'x' } })).rejects.toThrow(
      /append-only/,
    );
    await expect(prisma.auditLog.delete({ where: { id: entry.id } })).rejects.toThrow(/append-only/);
  });

  it('rejects non-lowercase user emails', async () => {
    await expect(
      prisma.user.create({ data: { email: `Upper-${randomUUID()}@Example.com`, name: 'U', passwordHash: 'x' } }),
    ).rejects.toThrow(/User_email_lowercase/);
  });

  it('rejects a department that is its own parent', async () => {
    const { organization } = await createOrgAndUser();
    const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'A' } });
    await expect(
      prisma.department.update({ where: { id: department.id }, data: { parentDepartmentId: department.id } }),
    ).rejects.toThrow(/Department_not_own_parent/);
  });

  it('enforces unique version numbers per agent', async () => {
    const { organization, user } = await createOrgAndUser();
    const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'D' } });
    const agent = await prisma.agent.create({
      data: { organizationId: organization.id, departmentId: department.id, name: 'CEO', role: 'CEO' },
    });
    const version = {
      agentId: agent.id,
      organizationId: organization.id,
      version: 1,
      provider: 'anthropic' as const,
      model: 'claude-sonnet-5-5',
      systemInstructions: 'x',
      capabilities: [],
      createdById: user.id,
    };
    await prisma.agentConfigVersion.create({ data: version });
    await expect(prisma.agentConfigVersion.create({ data: version })).rejects.toMatchObject({ code: 'P2002' });
  });
});
