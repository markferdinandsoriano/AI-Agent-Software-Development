import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPrismaClient } from '@aico/database';
import { runArtifactsGc } from '../src/artifacts-gc.ts';
import { loadWorkerEnv } from '../src/env.ts';
import { createWorkerArtifactStore } from '../src/store.ts';

// `pnpm artifacts:gc [--apply [--force]]` (ADR 0009, REQ-18, S1): lists orphan artifact objects older than 24 h;
// deletes them only with --apply, and refuses to delete more than half of the stored objects without --force.
const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (!process.env.WORKER_SKIP_DOTENV && existsSync(envFile)) process.loadEnvFile(envFile);

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const force = args.includes('--force');
const unknown = args.filter((arg) => !['--apply', '--force', '--dry-run'].includes(arg));
let exitCode = 0;
try {
  if (unknown.length > 0) throw new Error(`Unknown argument(s): ${unknown.join(' ')}. Usage: artifacts:gc [--apply [--force]]`);
  const env = loadWorkerEnv();
  const store = createWorkerArtifactStore(env);
  const prisma = createPrismaClient(env.DATABASE_URL, { poolSize: 2 });
  try {
    const result = await runArtifactsGc({ prisma, store, apply, force });
    console.log(`Artifact store root: ${store.root}`);
    console.log(`Scanned ${result.scanned} file(s) (${result.scannedObjects} object(s)); ${result.orphans.length} orphan(s) older than 24 h.`);
    for (const entry of result.orphans) console.log(`  ${entry}`);
    if (!apply) {
      console.log('Dry run: nothing deleted. Re-run with --apply to delete.');
    } else if (result.refused) {
      console.error('Refused: more than half of the stored objects would be deleted. Check DATABASE_URL and ARTIFACT_STORE_DIR, then add --force.');
      exitCode = 1;
    } else {
      console.log(`Deleted ${result.deleted.length} file(s).`);
    }
  } finally {
    await prisma.$disconnect();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  exitCode = 1;
}
process.exit(exitCode);
