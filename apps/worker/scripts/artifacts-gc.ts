import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPrismaClient } from '@aico/database';
import { runArtifactsGc } from '../src/artifacts-gc.ts';
import { loadWorkerEnv } from '../src/env.ts';
import { createWorkerArtifactStore } from '../src/store.ts';

// `pnpm artifacts:gc [--dry-run]`: sweep orphan artifact objects older than 24 h (ADR 0009, REQ-18).
const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (!process.env.WORKER_SKIP_DOTENV && existsSync(envFile)) process.loadEnvFile(envFile);

const dryRun = process.argv.includes('--dry-run');
let exitCode = 0;
try {
  const env = loadWorkerEnv();
  const store = createWorkerArtifactStore(env);
  const prisma = createPrismaClient(env.DATABASE_URL, { poolSize: 2 });
  try {
    const result = await runArtifactsGc({ prisma, store, dryRun });
    for (const entry of result.deleted) console.log(`${dryRun ? 'would delete' : 'deleted'} ${entry}`);
    console.log(`Scanned ${result.scanned} file(s); ${dryRun ? 'would delete' : 'deleted'} ${result.deleted.length} orphan(s) older than 24 h.`);
  } finally {
    await prisma.$disconnect();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  exitCode = 1;
}
process.exit(exitCode);
