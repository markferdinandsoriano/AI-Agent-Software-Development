import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FakeSandboxRunner, type FakeSandboxResponder } from '@aico/execution-sandbox';
import { LocalGitProvider } from '@aico/git-provider';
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

/** One local repository root and workspace root per test process (the worker's roles, on temp directories). */
const engineeringRoot = mkdtempSync(path.join(tmpdir(), 'aico-api-eng-'));
process.once('exit', () => rmSync(engineeringRoot, { recursive: true, force: true }));
export const testGitProvider = new LocalGitProvider({ reposDir: path.join(engineeringRoot, 'repos') });

/**
 * Like runProjectWork, with engineering configured (Phase 4): the local git provider and the fake sandbox, so FRONTEND
 * and BACKEND tasks open and merge real pull requests in a temporary bare repository.
 */
export async function runEngineeringWork(
  projectId: string,
  options: { transport?: FakeTransport; sandbox?: FakeSandboxResponder } = {},
): Promise<Orchestrator> {
  const queue = `api-test-${randomUUID()}`;
  await moveProjectJobs(projectId, queue);
  const orchestrator = new Orchestrator({
    prisma: testPrisma,
    transport: options.transport ?? new FakeTransport(),
    artifactStore: testArtifactStore,
    logger,
    queue,
    workerId: 'api-test',
    engineering: {
      gitProvider: testGitProvider,
      sandbox: new FakeSandboxRunner({ respond: options.sandbox }),
      workspaceRoot: path.join(engineeringRoot, 'work'),
      mergePollMs: 20,
    },
  });
  await orchestrator.drain();
  return orchestrator;
}
