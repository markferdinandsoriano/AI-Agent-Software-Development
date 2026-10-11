import { randomUUID } from 'node:crypto';
import { FakeTransport } from '@aico/agent-runtime';
import { createLogger } from '@aico/observability';
import { Orchestrator } from '@aico/orchestration';
import { testArtifactStore, testPrisma } from './helpers.ts';

const logger = createLogger({ name: 'api-test-worker', level: 'silent' });

/**
 * Runs a project's due work with the real orchestrator and the fake transport, on a private queue: the project's
 * queued jobs are moved there first, so a test never processes another test file's jobs.
 */
export async function runProjectWork(projectId: string, transport: FakeTransport = new FakeTransport()): Promise<Orchestrator> {
  const queue = `api-test-${randomUUID()}`;
  await moveProjectJobs(projectId, queue);
  const orchestrator = new Orchestrator({ prisma: testPrisma, transport, artifactStore: testArtifactStore, logger, queue, workerId: 'api-test' });
  await orchestrator.drain();
  return orchestrator;
}

export async function moveProjectJobs(projectId: string, queue: string): Promise<void> {
  await testPrisma.$executeRaw`
    UPDATE "Job" SET queue = ${queue}, "runAfter" = now()
    WHERE status = 'queued'
      AND payload->>'taskId' IN (SELECT id::text FROM "Task" WHERE "projectId" = ${projectId}::uuid)`;
}
