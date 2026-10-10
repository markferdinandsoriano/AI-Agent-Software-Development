import { utimesSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { artifactStorageKey, uuidv7 } from '@aico/artifact-store';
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
});
