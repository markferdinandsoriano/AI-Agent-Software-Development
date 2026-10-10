import { utimesSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { artifactStorageKey, auditLogStorageKey, reviewStorageKey, uuidv7 } from '@aico/artifact-store';
import { createPrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { createLogger } from '@aico/observability';
import { Orchestrator } from '@aico/orchestration';
import { FakeTransport } from '@aico/agent-runtime';
import { createCompany, createProject, testArtifactStore, uniqueQueue } from '@aico/orchestration/testing';
import { ARTIFACT_GC_GRACE_MS, runArtifactsGc } from './artifacts-gc.ts';

const prisma = createPrismaClient(TEST_DATABASE_URL);
afterAll(() => prisma.$disconnect());

describe('artifacts:gc (REQ-18, AC-13)', () => {
  it('deletes only unreferenced objects older than 24 h; --dry-run deletes nothing', async () => {
    const store = testArtifactStore();
    const orch = new Orchestrator({ prisma, transport: new FakeTransport(), artifactStore: store, logger: createLogger({ name: 't', level: 'silent' }), queue: uniqueQueue('gc'), workerId: 'gc' });
    const company = await createCompany(prisma);
    const { project } = await createProject(prisma, { ...company, ceoId: company.ceo.id, queue: orch.queue });
    await orch.drain();
    const rows = await prisma.artifact.findMany({ where: { projectId: project.id } });
    expect(rows).toHaveLength(3);

    const orphan = (age: number) => {
      const key = artifactStorageKey({ organizationId: company.organizationId, projectId: project.id, artifactId: uuidv7() });
      return { key, age };
    };
    const old = orphan(2 * ARTIFACT_GC_GRACE_MS);
    const fresh = orphan(60_000);
    const past = (ms: number) => new Date(Date.now() - ms);
    for (const { key, age } of [old, fresh]) {
      await store.put(key, Buffer.from('{}'));
      utimesSync(path.join(store.root, key), past(age), past(age));
    }
    // Referenced objects are old too: rows protect them, not their age.
    for (const row of rows) utimesSync(path.join(store.root, row.storageKey), past(3 * ARTIFACT_GC_GRACE_MS), past(3 * ARTIFACT_GC_GRACE_MS));

    // Dry run is the default: lists, deletes nothing.
    expect(await runArtifactsGc({ prisma, store, apply: false })).toEqual({ scanned: 5, scannedObjects: 5, orphans: [old.key], deleted: [], refused: false });
    expect(await store.exists(old.key)).toBe(true);
    expect(await runArtifactsGc({ prisma, store, apply: true })).toEqual({ scanned: 5, scannedObjects: 5, orphans: [old.key], deleted: [old.key], refused: false });
    expect(await store.exists(old.key)).toBe(false);
    expect(await store.exists(fresh.key)).toBe(true);
    for (const row of rows) expect(await store.get(row.storageKey, row.sha256)).toBeInstanceOf(Buffer);
  });

  it('refuses to delete more than half of the stored objects without --force (S1)', async () => {
    const store = testArtifactStore();
    const company = await createCompany(prisma);
    const { project } = await createProject(prisma, { ...company, ceoId: company.ceo.id, queue: uniqueQueue('gc2') });
    const past = new Date(Date.now() - 2 * ARTIFACT_GC_GRACE_MS);
    const keys = [1, 2, 3].map(() => artifactStorageKey({ organizationId: company.organizationId, projectId: project.id, artifactId: uuidv7() }));
    for (const key of keys) {
      await store.put(key, Buffer.from('{}'));
      utimesSync(path.join(store.root, key), past, past);
    }
    const refused = await runArtifactsGc({ prisma, store, apply: true });
    expect(refused).toMatchObject({ refused: true, deleted: [] });
    expect(refused.orphans).toHaveLength(3);
    for (const key of keys) expect(await store.exists(key)).toBe(true);
    const forced = await runArtifactsGc({ prisma, store, apply: true, force: true });
    expect(forced).toMatchObject({ refused: false });
    expect(forced.deleted).toHaveLength(3);
  });

  it('keeps referenced review and audit objects and sweeps an unreferenced one (Phase 5, REQ-6, AC-4)', async () => {
    const store = testArtifactStore();
    const company = await createCompany(prisma);
    const { project, task } = await createProject(prisma, { ...company, ceoId: company.ceo.id, queue: uniqueQueue('gc3') });
    const run = await prisma.agentRun.create({
      data: {
        organizationId: company.organizationId, projectId: project.id, taskId: task.id, agentId: company.ceo.id, agentConfigVersionId: company.ceo.currentConfigVersionId!,
        attempt: 1, status: 'succeeded', idempotencyKey: `task:${task.id}`, traceId: 'a'.repeat(32), model: 'm', transport: 'fake',
      },
    });
    const repository = await prisma.repository.create({ data: { organizationId: company.organizationId, projectId: project.id, provider: 'local', name: project.id, templateVersion: 2 } });
    const pr = await prisma.pullRequest.create({
      data: {
        organizationId: company.organizationId, projectId: project.id, repositoryId: repository.id, taskId: task.id, runId: run.id, attempt: 1, number: 1,
        branch: 'task/x-1', title: 't', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), body: 'b', codeChange: {},
      },
    });
    const past = new Date(Date.now() - 2 * ARTIFACT_GC_GRACE_MS);
    const put = async (key: string) => {
      const stored = await store.put(key, Buffer.from('{}'));
      utimesSync(path.join(store.root, key), past, past);
      return stored;
    };
    const reviewId = uuidv7();
    const reviewKey = reviewStorageKey({ organizationId: company.organizationId, projectId: project.id, reviewId });
    const review = await put(reviewKey);
    // A review row belongs to a nested review run of the coding run (ADR 0013).
    const nested = await prisma.agentRun.create({
      data: {
        organizationId: company.organizationId, projectId: project.id, taskId: task.id, agentId: company.ceo.id, agentConfigVersionId: company.ceo.currentConfigVersionId!,
        attempt: 1, status: 'succeeded', idempotencyKey: `task:${task.id}`, traceId: 'a'.repeat(32), model: 'm', transport: 'fake', parentRunId: run.id, purpose: 'security_review',
      },
    });
    await prisma.pullRequestReview.create({
      data: {
        id: reviewId, organizationId: company.organizationId, projectId: project.id, pullRequestId: pr.id, runId: nested.id, parentRunId: run.id, kind: 'security', round: 0,
        headSha: 'a'.repeat(40), verdict: 'passed', counts: {}, documentKey: reviewKey, documentSha256: review.sha256, documentSizeBytes: review.size, summary: 's',
      },
    });
    const auditId = uuidv7();
    const auditKey = auditLogStorageKey({ organizationId: company.organizationId, projectId: project.id, auditId });
    const audit = await put(auditKey);
    await prisma.dependencyAudit.create({
      data: { id: auditId, organizationId: company.organizationId, repositoryId: repository.id, lockfileSha256: 'c'.repeat(64), status: 'passed', advisories: [], counts: {}, logKey: auditKey, logSha256: audit.sha256, logSizeBytes: audit.size },
    });
    const orphanReview = reviewStorageKey({ organizationId: company.organizationId, projectId: project.id, reviewId: uuidv7() });
    const orphanAudit = auditLogStorageKey({ organizationId: company.organizationId, projectId: project.id, auditId: uuidv7() });
    await put(orphanReview);
    await put(orphanAudit);
    const result = await runArtifactsGc({ prisma, store, apply: true });
    expect(result.orphans.sort()).toEqual([orphanAudit, orphanReview].sort());
    expect(await store.exists(reviewKey)).toBe(true);
    expect(await store.exists(auditKey)).toBe(true);
    expect(await store.exists(orphanReview)).toBe(false);
  });
});
