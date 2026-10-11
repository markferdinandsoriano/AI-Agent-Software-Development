import { randomUUID } from 'node:crypto';
import { createPrismaClient, type PrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { INTEGRATIONS_QUEUE } from '@aico/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { createOrganization, uniqueQueue } from '../test/fixtures.ts';
import {
  claimIntegrationJobs,
  enqueueIntegrationJob,
  INTEGRATION_JOB_KINDS,
  INTEGRATION_JOB_MAX_ATTEMPTS,
  type IntegrationJob,
} from './integrations-queue.ts';
import { claimDeployJobs, claimJobs, finishJob } from './queue.ts';

/** ADR 0019: the integrations queue (C-28 one pending job per kind, connection and board; C-9 claim separation). */
const prisma: PrismaClient = createPrismaClient(TEST_DATABASE_URL);
afterAll(async () => {
  await prisma.$disconnect();
});

async function scenario() {
  const ctx = await createOrganization(prisma);
  const connection = await prisma.mcpConnection.create({
    data: { organizationId: ctx.organizationId, name: `C ${randomUUID()}`, url: 'https://mcp.example.com/mcp', authType: 'bearer', createdById: ctx.userId },
  });
  const board = await prisma.externalBoard.create({ data: { organizationId: ctx.organizationId, connectionId: connection.id, externalId: randomUUID(), name: 'B' } });
  return { ...ctx, connectionId: connection.id, boardId: board.id, queue: uniqueQueue('integrations') };
}

type Scenario = Awaited<ReturnType<typeof scenario>>;

function enqueue(s: Scenario, job: IntegrationJob, extra: { excludeJobId?: string; queue?: string } = {}) {
  return prisma.$transaction((tx) => enqueueIntegrationJob(tx, { organizationId: s.organizationId, job, queue: extra.queue ?? s.queue, excludeJobId: extra.excludeJobId }));
}

const jobsOn = (queue: string) => prisma.job.findMany({ where: { queue }, orderBy: { id: 'asc' } });

async function detailRequest(s: Scenario) {
  return prisma.externalItemDetailRequest.create({
    data: { organizationId: s.organizationId, connectionId: s.connectionId, boardId: s.boardId, itemIds: [randomUUID()], requestedById: s.userId },
  });
}

describe('enqueueIntegrationJob', () => {
  it('queues a job with ids only in the payload, no project, three attempts, on the integrations queue by default', async () => {
    const s = await scenario();
    const result = await prisma.$transaction((tx) =>
      enqueueIntegrationJob(tx, { organizationId: s.organizationId, job: { kind: 'mcp_sync_tools', connectionId: s.connectionId } }),
    );
    expect(result.enqueued).toBe(true);
    const job = await prisma.job.findUniqueOrThrow({ where: { id: result.jobId } });
    expect(job).toMatchObject({ queue: INTEGRATIONS_QUEUE, kind: 'mcp_sync_tools', status: 'queued', projectId: null, maxAttempts: INTEGRATION_JOB_MAX_ATTEMPTS, organizationId: s.organizationId });
    expect(job.payload).toEqual({ connectionId: s.connectionId });
    await prisma.job.update({ where: { id: job.id }, data: { status: 'done' } });
  });

  it('keeps one pending job per kind and connection: a repeat returns the pending one (REQ-43, C-28)', async () => {
    const s = await scenario();
    const first = await enqueue(s, { kind: 'mcp_sync_tools', connectionId: s.connectionId });
    const second = await enqueue(s, { kind: 'mcp_sync_tools', connectionId: s.connectionId });
    expect(first.enqueued).toBe(true);
    expect(second).toEqual({ enqueued: false, jobId: first.jobId });
    // Other kinds are independent.
    expect((await enqueue(s, { kind: 'mcp_oauth_discover', connectionId: s.connectionId })).enqueued).toBe(true);
    expect(await jobsOn(s.queue)).toHaveLength(2);
  });

  it('a leased job still counts as pending; a finished one does not (AC-50)', async () => {
    const s = await scenario();
    const first = await enqueue(s, { kind: 'mcp_sync_tools', connectionId: s.connectionId });
    const [claimed] = await claimIntegrationJobs(prisma, { queue: s.queue, workerId: 'w', limit: 1, leaseMs: 60_000 });
    expect(claimed?.id).toBe(first.jobId);
    expect((await enqueue(s, { kind: 'mcp_sync_tools', connectionId: s.connectionId })).enqueued).toBe(false);
    // The running job may enqueue its own successor (e.g. a stale-revision result is discarded and re-run).
    const successor = await enqueue(s, { kind: 'mcp_sync_tools', connectionId: s.connectionId }, { excludeJobId: first.jobId });
    expect(successor.enqueued).toBe(true);
    await prisma.$transaction((tx) => finishJob(tx, first.jobId, 'done'));
    await prisma.$transaction((tx) => finishJob(tx, successor.jobId, 'done'));
    expect((await enqueue(s, { kind: 'mcp_sync_tools', connectionId: s.connectionId })).enqueued).toBe(true);
  });

  it('dedupes board syncs per board, with discovery (no board) separate', async () => {
    const s = await scenario();
    const other = await prisma.externalBoard.create({ data: { organizationId: s.organizationId, connectionId: s.connectionId, externalId: randomUUID(), name: 'B2' } });
    const results = [
      await enqueue(s, { kind: 'board_sync', connectionId: s.connectionId, boardId: null }),
      await enqueue(s, { kind: 'board_sync', connectionId: s.connectionId, boardId: s.boardId }),
      await enqueue(s, { kind: 'board_sync', connectionId: s.connectionId, boardId: other.id }),
      await enqueue(s, { kind: 'board_sync', connectionId: s.connectionId, boardId: null }),
      await enqueue(s, { kind: 'board_sync', connectionId: s.connectionId, boardId: s.boardId }),
    ];
    expect(results.map((r) => r.enqueued)).toEqual([true, true, true, false, false]);
    const payloads = (await jobsOn(s.queue)).map((job) => job.payload);
    expect(payloads).toEqual(
      expect.arrayContaining([
        { connectionId: s.connectionId, boardId: null },
        { connectionId: s.connectionId, boardId: s.boardId },
        { connectionId: s.connectionId, boardId: other.id },
      ]),
    );
  });

  it('queues one item_details job per detail request (Amendment 2), with the request id, never the item ids', async () => {
    const s = await scenario();
    const a = await detailRequest(s);
    const b = await detailRequest(s);
    const first = await enqueue(s, { kind: 'item_details', connectionId: s.connectionId, boardId: s.boardId, requestId: a.id });
    const again = await enqueue(s, { kind: 'item_details', connectionId: s.connectionId, boardId: s.boardId, requestId: a.id });
    const second = await enqueue(s, { kind: 'item_details', connectionId: s.connectionId, boardId: s.boardId, requestId: b.id });
    expect([first.enqueued, again.enqueued, second.enqueued]).toEqual([true, false, true]);
    expect(again.jobId).toBe(first.jobId);
    const jobs = await jobsOn(s.queue);
    expect(jobs.map((job) => Object.keys(job.payload as object).sort())).toEqual([
      ['boardId', 'connectionId', 'requestId'],
      ['boardId', 'connectionId', 'requestId'],
    ]);
    expect(JSON.stringify(jobs.map((job) => job.payload))).not.toContain(a.itemIds[0]);
  });

  it("refuses another organization's connection, a board of another connection and a foreign detail request", async () => {
    const s = await scenario();
    const t = await scenario();
    await expect(
      prisma.$transaction((tx) => enqueueIntegrationJob(tx, { organizationId: t.organizationId, job: { kind: 'mcp_sync_tools', connectionId: s.connectionId }, queue: s.queue })),
    ).rejects.toThrow(/not found/);
    await expect(enqueue(s, { kind: 'board_sync', connectionId: s.connectionId, boardId: t.boardId })).rejects.toThrow(/not found/);
    const foreign = await detailRequest(t);
    await expect(enqueue(s, { kind: 'item_details', connectionId: s.connectionId, boardId: s.boardId, requestId: foreign.id })).rejects.toThrow(/not found/);
    expect(await jobsOn(s.queue)).toHaveLength(0);
  });

  it('serializes concurrent requests on the connection row: exactly one job', async () => {
    const s = await scenario();
    const results = await Promise.all(Array.from({ length: 5 }, () => enqueue(s, { kind: 'mcp_sync_tools', connectionId: s.connectionId })));
    expect(results.filter((r) => r.enqueued)).toHaveLength(1);
    expect(await jobsOn(s.queue)).toHaveLength(1);
  });

  it('rolls back with its transaction', async () => {
    const s = await scenario();
    await expect(
      prisma.$transaction(async (tx) => {
        await enqueueIntegrationJob(tx, { organizationId: s.organizationId, job: { kind: 'mcp_sync_tools', connectionId: s.connectionId }, queue: s.queue });
        throw new Error('audit failed');
      }),
    ).rejects.toThrow('audit failed');
    expect(await jobsOn(s.queue)).toHaveLength(0);
  });
});

describe('claimIntegrationJobs', () => {
  it('leases due jobs FIFO with their typed payloads, one at a time per organization (S1)', async () => {
    const s = await scenario();
    const request = await detailRequest(s);
    await enqueue(s, { kind: 'mcp_sync_tools', connectionId: s.connectionId });
    await enqueue(s, { kind: 'board_sync', connectionId: s.connectionId, boardId: null });
    await enqueue(s, { kind: 'item_details', connectionId: s.connectionId, boardId: s.boardId, requestId: request.id });
    const seen: IntegrationJob[] = [];
    for (let round = 0; round < 3; round++) {
      const claimed = await claimIntegrationJobs(prisma, { queue: s.queue, workerId: 'w1', limit: 10, leaseMs: 60_000 });
      expect(claimed).toHaveLength(1);
      const [c] = claimed;
      expect(c).toMatchObject({ organizationId: s.organizationId, queue: s.queue, attempts: 1, maxAttempts: INTEGRATION_JOB_MAX_ATTEMPTS });
      expect(c!.leaseToken).toMatch(/^[0-9a-f-]{36}$/);
      expect((await prisma.job.findUniqueOrThrow({ where: { id: c!.id } })).leasedBy).toBe('w1');
      // While it is leased, the organization gets nothing more.
      expect(await claimIntegrationJobs(prisma, { queue: s.queue, workerId: 'w2', limit: 10, leaseMs: 60_000 })).toEqual([]);
      seen.push(c!.job);
      await prisma.$transaction((tx) => finishJob(tx, c!.id, 'done'));
    }
    expect(seen).toEqual([
      { kind: 'mcp_sync_tools', connectionId: s.connectionId },
      { kind: 'board_sync', connectionId: s.connectionId, boardId: null },
      { kind: 'item_details', connectionId: s.connectionId, boardId: s.boardId, requestId: request.id },
    ]);
    expect(await claimIntegrationJobs(prisma, { queue: s.queue, workerId: 'w2', limit: 10, leaseMs: 60_000 })).toEqual([]);
  });

  it("S1: one organization's backlog on slow servers never holds back another organization's sign-in", async () => {
    const a = await scenario();
    const queue = a.queue;
    // Organization A: five tool syncs on five (slow) servers, all queued first.
    for (let i = 0; i < 5; i++) {
      const conn = await prisma.mcpConnection.create({
        data: { organizationId: a.organizationId, name: `Slow ${randomUUID()}`, url: `https://slow-${i}.example/mcp`, authType: 'bearer', createdById: a.userId },
      });
      await enqueue(a, { kind: 'mcp_sync_tools', connectionId: conn.id });
    }
    await prisma.job.updateMany({ where: { queue }, data: { runAfter: new Date(Date.now() - 60_000) } });
    // Organization B: one OAuth discovery, queued last.
    const b = await scenario();
    const discovery = await enqueue(b, { kind: 'mcp_oauth_discover', connectionId: b.connectionId }, { queue });

    // The lane's first claim round (concurrency 2): B's sign-in, and one job of A, never two of A.
    const first = await claimIntegrationJobs(prisma, { queue, workerId: 'lane', limit: 2, leaseMs: 60_000 });
    expect(first.map((c) => c.organizationId).sort()).toEqual([a.organizationId, b.organizationId].sort());
    expect(first[0]).toMatchObject({ id: discovery.jobId, organizationId: b.organizationId });
    // A's job is still running (slow): A gets no second slot, even with free capacity.
    expect(await claimIntegrationJobs(prisma, { queue, workerId: 'lane', limit: 2, leaseMs: 60_000 })).toEqual([]);
    expect(await prisma.job.count({ where: { queue, organizationId: a.organizationId, status: 'queued' } })).toBe(4);
  });

  it('S1: sign-in steps are claimed before older jobs of other kinds, even with a single slot', async () => {
    const a = await scenario();
    const b = await scenario();
    await enqueue(a, { kind: 'board_sync', connectionId: a.connectionId, boardId: null });
    await prisma.job.updateMany({ where: { queue: a.queue }, data: { runAfter: new Date(Date.now() - 60_000) } });
    const exchange = await enqueue(b, { kind: 'mcp_oauth_exchange', connectionId: b.connectionId }, { queue: a.queue });
    const [claimed] = await claimIntegrationJobs(prisma, { queue: a.queue, workerId: 'lane', limit: 1, leaseMs: 60_000 });
    expect(claimed?.id).toBe(exchange.jobId);
  });

  it('honours the limit, skips jobs not yet due and other queues', async () => {
    const s = await scenario();
    const other = await scenario();
    await enqueue(s, { kind: 'mcp_sync_tools', connectionId: s.connectionId });
    await enqueue(s, { kind: 'mcp_oauth_discover', connectionId: s.connectionId });
    await prisma.$transaction((tx) =>
      enqueueIntegrationJob(tx, { organizationId: s.organizationId, job: { kind: 'mcp_oauth_exchange', connectionId: s.connectionId }, queue: s.queue, runAfter: new Date(Date.now() + 3_600_000) }),
    );
    await enqueue(other, { kind: 'mcp_sync_tools', connectionId: other.connectionId });
    expect(await claimIntegrationJobs(prisma, { queue: s.queue, workerId: 'w', limit: 0, leaseMs: 60_000 })).toEqual([]);
    const [first] = await claimIntegrationJobs(prisma, { queue: s.queue, workerId: 'w', limit: 1, leaseMs: 60_000 });
    expect(first?.job.kind).toBe('mcp_oauth_discover');
    await prisma.$transaction((tx) => finishJob(tx, first!.id, 'done'));
    expect(await claimIntegrationJobs(prisma, { queue: s.queue, workerId: 'w', limit: 5, leaseMs: 60_000 })).toHaveLength(1);
    expect(await claimIntegrationJobs(prisma, { queue: s.queue, workerId: 'w', limit: 5, leaseMs: 60_000 })).toEqual([]);
  });

  it('dead-letters an unreadable payload instead of returning it', async () => {
    const s = await scenario();
    const bad = [
      { kind: 'mcp_sync_tools' as const, payload: { connectionId: 'nope' } },
      { kind: 'board_sync' as const, payload: { boardId: s.boardId } },
      { kind: 'item_details' as const, payload: { connectionId: s.connectionId, boardId: s.boardId } },
    ];
    for (const job of bad)
      await prisma.job.create({ data: { organizationId: s.organizationId, queue: s.queue, kind: job.kind, payload: job.payload, idempotencyKey: `bad:${randomUUID()}`, maxAttempts: 3 } });
    expect(await claimIntegrationJobs(prisma, { queue: s.queue, workerId: 'w', limit: 10, leaseMs: 60_000 })).toEqual([]);
    const rows = await jobsOn(s.queue);
    expect(rows.map((row) => [row.status, row.lastError, row.leaseToken])).toEqual(bad.map(() => ['dead', 'Unreadable job payload', null]));
  });

  it('never claims run_task or deploy jobs, and the run and deploy claims never take integration jobs (C-9)', async () => {
    const s = await scenario();
    const project = await prisma.project.create({ data: { organizationId: s.organizationId, name: 'P', brief: 'B', createdById: s.userId } });
    const task = await prisma.task.create({ data: { organizationId: s.organizationId, projectId: project.id, title: 't', objective: 'o', assigneeRole: 'CEO' } });
    await prisma.job.create({ data: { organizationId: s.organizationId, projectId: project.id, queue: s.queue, kind: 'run_task', payload: { taskId: task.id }, idempotencyKey: `t:${randomUUID()}` } });
    await prisma.job.create({ data: { organizationId: s.organizationId, projectId: project.id, queue: s.queue, kind: 'deploy', payload: { deploymentId: randomUUID() }, idempotencyKey: `d:${randomUUID()}` } });
    for (const kind of INTEGRATION_JOB_KINDS.filter((k) => k !== 'item_details' && k !== 'board_sync'))
      await enqueue(s, { kind, connectionId: s.connectionId } as IntegrationJob);
    await enqueue(s, { kind: 'board_sync', connectionId: s.connectionId, boardId: null });

    expect(await claimJobs(prisma, { queue: s.queue, workerId: 'run', limit: 10, leaseMs: 60_000 })).toEqual([
      expect.objectContaining({ taskId: task.id }),
    ]);
    expect(await claimDeployJobs(prisma, { queue: s.queue, workerId: 'deploy', limit: 10, leaseMs: 60_000 })).toHaveLength(1);
    const integration = [];
    for (;;) {
      const claimed = await claimIntegrationJobs(prisma, { queue: s.queue, workerId: 'int', limit: 10, leaseMs: 60_000 });
      if (claimed.length === 0) break;
      integration.push(...claimed);
      for (const c of claimed) await prisma.$transaction((tx) => finishJob(tx, c.id, 'done'));
    }
    // Sign-in steps first (S1), then FIFO.
    expect(integration.map((c) => c.job.kind)).toEqual(['mcp_oauth_discover', 'mcp_oauth_exchange', 'mcp_sync_tools', 'board_sync']);
    const rows = await jobsOn(s.queue);
    expect(rows.filter((row) => row.leasedBy === 'int').every((row) => (INTEGRATION_JOB_KINDS as readonly string[]).includes(row.kind))).toBe(true);
    expect(rows.filter((row) => row.leasedBy === 'int')).toHaveLength(4);
  });
});
