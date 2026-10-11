import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPrismaClient } from './index.ts';
import { TEST_DATABASE_URL } from './testing.ts';

const prisma = createPrismaClient(TEST_DATABASE_URL);
afterAll(() => prisma.$disconnect());

/** Counts queries sent to a pg client that was still executing another one (pg@9 removes that queueing). */
let overlapping: string[] = [];
const originalQuery = pg.Client.prototype.query;
beforeEach(() => {
  overlapping = [];
  type Internals = { _activeQuery: unknown; _queryQueue: unknown[] };
  pg.Client.prototype.query = function (this: pg.Client & Internals, ...args: unknown[]) {
    if (this._activeQuery || this._queryQueue.length > 0) {
      const config = args[0] as string | { text?: string };
      overlapping.push(typeof config === 'string' ? config : String(config.text));
    }
    return (originalQuery as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof originalQuery;
});
afterEach(() => {
  pg.Client.prototype.query = originalQuery;
});

async function seed() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({ data: { name: 'Org', slug: `org-${suffix}` } });
  const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'D' } });
  await prisma.agent.create({ data: { organizationId: organization.id, departmentId: department.id, name: 'CEO', role: 'CEO' } });
  return { organization, department };
}

describe('interactive transactions send one query at a time on their connection', () => {
  it('loads several included relations in a transaction without overlapping queries', async () => {
    const { organization } = await seed();
    const agents = await prisma.$transaction((tx) =>
      tx.agent.findMany({ where: { organizationId: organization.id }, include: { department: true, organization: true, configVersions: true } }),
    );
    expect(agents).toHaveLength(1);
    expect(agents[0]!.department.name).toBe('D');
    expect(overlapping).toEqual([]);
  });

  it('serializes concurrent calls on one transaction client and keeps each result', async () => {
    const { organization, department } = await seed();
    /* eslint-disable no-restricted-syntax -- the overlap this test proves the adapter serializes */
    const [org, dept, count] = await prisma.$transaction((tx) =>
      Promise.all([
        tx.organization.findUniqueOrThrow({ where: { id: organization.id } }),
        tx.department.findUniqueOrThrow({ where: { id: department.id } }),
        tx.agent.count({ where: { organizationId: organization.id } }),
      ]),
    );
    /* eslint-enable no-restricted-syntax */
    expect([org.id, dept.id, count]).toEqual([organization.id, department.id, 1]);
    expect(overlapping).toEqual([]);
  });

  it('queues the savepoints of nested transactions with the other statements (CR-3)', async () => {
    const { organization, department } = await seed();
    /* eslint-disable no-restricted-syntax -- the overlap this test proves the adapter serializes */
    // Prisma runs one nested transaction at a time; each overlaps here with a statement of the outer one.
    const [[kept, keptDept], [failed, failedDept]] = await prisma.$transaction(async (tx) => [
      await Promise.all([
        // SAVEPOINT, INSERT, RELEASE SAVEPOINT
        tx.$transaction((inner) => inner.department.create({ data: { organizationId: organization.id, name: 'Nested kept' } })),
        tx.department.findUniqueOrThrow({ where: { id: department.id } }),
      ]),
      await Promise.all([
        // SAVEPOINT, INSERT, ROLLBACK TO SAVEPOINT
        tx
          .$transaction(async (inner) => {
            await inner.department.create({ data: { organizationId: organization.id, name: 'Nested rolled back' } });
            throw new Error('roll back the savepoint');
          })
          .catch((error: unknown) => (error as Error).message),
        tx.department.findUniqueOrThrow({ where: { id: department.id } }),
      ]),
    ]);
    /* eslint-enable no-restricted-syntax */
    expect([kept.name, keptDept.id, failed, failedDept.id]).toEqual(['Nested kept', department.id, 'roll back the savepoint', department.id]);
    expect(overlapping).toEqual([]);
    const names = (await prisma.department.findMany({ where: { organizationId: organization.id } })).map((d) => d.name).sort();
    expect(names).toEqual(['D', 'Nested kept']);
  });

  it('still rolls back on a failed query and leaves the client usable', async () => {
    const { organization } = await seed();
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.department.create({ data: { organizationId: organization.id, name: 'Rolled back' } });
        await tx.$queryRaw`SELECT 1 / 0`;
      }),
    ).rejects.toThrow();
    expect(await prisma.department.count({ where: { organizationId: organization.id, name: 'Rolled back' } })).toBe(0);
    expect(await prisma.$transaction((tx) => tx.department.count({ where: { organizationId: organization.id } }))).toBe(1);
  });
});
