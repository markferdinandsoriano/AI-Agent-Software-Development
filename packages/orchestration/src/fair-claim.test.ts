import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { createCompany, createProject, uniqueQueue } from '../test/fixtures.ts';
import { chooseFairJobs, claimJobs } from './queue.ts';

/** ADR 0017, REQ-86–REQ-88, AC-43: the fair multi-project claim with per-project and per-organization caps. */
const prisma = createPrismaClient(TEST_DATABASE_URL);
afterAll(() => prisma.$disconnect());

const at = (s: number) => new Date(Date.UTC(2026, 9, 11, 0, 0, s));
const caps = (entries: [string, number, number | null][]) => new Map(entries.map(([org, perProject, perOrganization]) => [org, { perProject, perOrganization }]));

describe('chooseFairJobs (pure)', () => {
  it("takes each project's oldest job before any project's second", () => {
    const candidates = [
      { id: 'a1', projectId: 'A', organizationId: 'o1', runAfter: at(1) },
      { id: 'a2', projectId: 'A', organizationId: 'o1', runAfter: at(2) },
      { id: 'a3', projectId: 'A', organizationId: 'o1', runAfter: at(3) },
      { id: 'b1', projectId: 'B', organizationId: 'o1', runAfter: at(10) },
    ];
    expect(chooseFairJobs({ candidates, leased: [], caps: caps([['o1', 3, null]]), limit: 2 })).toEqual(['a1', 'b1']);
    expect(chooseFairJobs({ candidates, leased: [], caps: caps([['o1', 3, null]]), limit: 4 })).toEqual(['a1', 'b1', 'a2', 'a3']);
  });

  it('skips projects at their cap and organizations at theirs, counting leased jobs and earlier picks', () => {
    const candidates = [
      { id: 'a1', projectId: 'A', organizationId: 'o1', runAfter: at(1) },
      { id: 'a2', projectId: 'A', organizationId: 'o1', runAfter: at(2) },
      { id: 'b1', projectId: 'B', organizationId: 'o1', runAfter: at(3) },
      { id: 'c1', projectId: 'C', organizationId: 'o2', runAfter: at(4) },
      { id: 'c2', projectId: 'C', organizationId: 'o2', runAfter: at(5) },
    ];
    const picked = chooseFairJobs({
      candidates,
      leased: [{ projectId: 'A', organizationId: 'o1', count: 1 }],
      caps: caps([
        ['o1', 2, 2],
        ['o2', 1, null],
      ]),
      limit: 10,
    });
    // A has one leased: a1 fits (2 per project), then o1 is at 2; C takes one (1 per project).
    expect(picked).toEqual(['a1', 'c1']);
  });

  it('treats jobs without a project as their own project', () => {
    const candidates = [
      { id: 'x', projectId: null, organizationId: 'o1', runAfter: at(1) },
      { id: 'y', projectId: null, organizationId: 'o1', runAfter: at(2) },
    ];
    expect(chooseFairJobs({ candidates, leased: [], caps: caps([['o1', 1, null]]), limit: 5 })).toEqual(['x', 'y']);
  });
});

describe('claimJobs (PostgreSQL)', () => {
  it('serves a newer project before the third job of a busy one and honours the caps across claims (AC-43)', async () => {
    const queue = uniqueQueue('fair');
    const company = await createCompany(prisma, {});
    await prisma.organization.update({ where: { id: company.organizationId }, data: { maxConcurrentRunsPerProject: 2, maxConcurrentRuns: 3 } });
    const projectQueue = uniqueQueue('setup');
    const { project: busy } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: projectQueue, name: 'Busy' });
    const { project: fresh } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: projectQueue, name: 'Fresh' });
    const job = (projectId: string, seconds: number) =>
      prisma.job.create({
        data: { organizationId: company.organizationId, projectId, queue, kind: 'run_task', payload: { taskId: randomUUID() }, runAfter: new Date(Date.now() - 600_000 + seconds * 1000), idempotencyKey: randomUUID() },
        select: { id: true },
      });
    const b1 = await job(busy.id, 1);
    const b2 = await job(busy.id, 2);
    const b3 = await job(busy.id, 3);
    const f1 = await job(fresh.id, 10);
    const f2 = await job(fresh.id, 11);
    const first = await claimJobs(prisma, { queue, workerId: 'w', limit: 2, leaseMs: 60_000 });
    expect(first.map((j) => j.id).sort()).toEqual([b1.id, f1.id].sort());
    // The organization cap is 3: one more, the busy project's second (it is older than the fresh one's second).
    const second = await claimJobs(prisma, { queue, workerId: 'w', limit: 5, leaseMs: 60_000 });
    expect(second.map((j) => j.id)).toEqual([b2.id]);
    expect(await claimJobs(prisma, { queue, workerId: 'w', limit: 5, leaseMs: 60_000 })).toEqual([]);
    // Finishing a fresh job frees an organization slot; busy is at its cap of 2, so fresh's second goes next.
    await prisma.job.update({ where: { id: f1.id }, data: { status: 'done', leaseToken: null } });
    const third = await claimJobs(prisma, { queue, workerId: 'w', limit: 5, leaseMs: 60_000 });
    expect(third.map((j) => j.id)).toEqual([f2.id]);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: b3.id } })).status).toBe('queued');
  });

  it('never leases more than the caps under concurrent claims', async () => {
    const queue = uniqueQueue('fair');
    const company = await createCompany(prisma, {});
    await prisma.organization.update({ where: { id: company.organizationId }, data: { maxConcurrentRunsPerProject: 2, maxConcurrentRuns: null } });
    const { project } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: uniqueQueue('setup') });
    for (let i = 0; i < 6; i++) {
      await prisma.job.create({ data: { organizationId: company.organizationId, projectId: project.id, queue, kind: 'run_task', payload: { taskId: randomUUID() }, runAfter: new Date(Date.now() - 60_000), idempotencyKey: randomUUID() } });
    }
    const claims = await Promise.all(Array.from({ length: 4 }, (_, i) => claimJobs(prisma, { queue, workerId: `w${i}`, limit: 2, leaseMs: 60_000 })));
    expect(claims.flat()).toHaveLength(2);
  });

  it('caps an organization without maxConcurrentRuns at the default organization cap (S6-3)', async () => {
    const queue = uniqueQueue('fair');
    const company = await createCompany(prisma, {});
    const other = await createCompany(prisma, {});
    await prisma.organization.updateMany({ where: { id: { in: [company.organizationId, other.organizationId] } }, data: { maxConcurrentRunsPerProject: 8, maxConcurrentRuns: null } });
    const setupQueue = uniqueQueue('setup');
    const { project: a } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: setupQueue, name: 'A' });
    const { project: b } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: setupQueue, name: 'B' });
    const { project: c } = await createProject(prisma, { organizationId: other.organizationId, userId: other.userId, ceoId: other.ceo.id, queue: setupQueue, name: 'C' });
    const job = (organizationId: string, projectId: string, seconds: number) =>
      prisma.job.create({
        data: { organizationId, projectId, queue, kind: 'run_task', payload: { taskId: randomUUID() }, runAfter: new Date(Date.now() - 600_000 + seconds * 1000), idempotencyKey: randomUUID() },
        select: { id: true },
      });
    for (let i = 0; i < 4; i++) {
      await job(company.organizationId, a.id, i);
      await job(company.organizationId, b.id, i + 10);
    }
    const c1 = await job(other.organizationId, c.id, 100);
    // WORKER_CONCURRENCY 4: ceil(4 / 2) = 2 runs for an organization without its own cap; the rest is the other's.
    const claimed = await claimJobs(prisma, { queue, workerId: 'w', limit: 4, leaseMs: 60_000, defaultOrganizationCap: 2 });
    const byOrg = (organizationId: string) => claimed.filter((j) => j.organizationId === organizationId).length;
    expect(byOrg(company.organizationId)).toBe(2);
    expect(claimed.map((j) => j.id)).toContain(c1.id);
    // Its own maxConcurrentRuns wins over the default.
    await prisma.organization.update({ where: { id: company.organizationId }, data: { maxConcurrentRuns: 3 } });
    expect((await claimJobs(prisma, { queue, workerId: 'w', limit: 4, leaseMs: 60_000, defaultOrganizationCap: 2 })).map((j) => j.organizationId)).toEqual([company.organizationId]);
  });
});

