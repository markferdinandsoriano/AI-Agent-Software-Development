import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createArtifactStore, readOnlyArtifactStore, resolveArtifactStoreDir } from '@aico/artifact-store';
import { createNotificationListener, createPrismaClient } from '@aico/database';
import { buildApp } from './app.ts';
import { assertCredentialKeyConfigured } from './lib/github.ts';
import { EventHub } from './modules/events/hub.ts';
import { type Env, loadEnv, removedEnvWarnings } from './env.ts';

// Local development convenience: load the repo-root .env without overriding variables already set.
const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

let env: Env;
try {
  env = loadEnv();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}

const prisma = createPrismaClient(env.DATABASE_URL);
// ADR 0020 (REQ-9): production needs the credentials key once any organization has connected GitHub.
try {
  await assertCredentialKeyConfigured(env, () => prisma.gitHubConnection.count());
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
}
// Read-only use (REQ-17): the API never creates the root; a missing or unreadable object is a 500 at read time.
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
// S3: the API holds only { get, exists }; no write, list or delete path is reachable from this process.
const artifactStore = readOnlyArtifactStore(
  createArtifactStore({ driver: env.ARTIFACT_STORE_DRIVER, dir: resolveArtifactStoreDir(env.ARTIFACT_STORE_DIR, repoRoot) }),
);
// One dedicated LISTEN connection per process, outside the Prisma pool (ADR 0008).
const listener = createNotificationListener(env.DATABASE_URL);
const events = new EventHub({ source: listener, prisma });
let shuttingDown = false;
let app: Awaited<ReturnType<typeof buildApp>> | undefined;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  setTimeout(() => process.exit(1), 10_000).unref();
  let exitCode = 0;
  try {
    app?.log.info({ signal }, 'Shutting down');
    // preClose ends the open streams so close() does not wait for them.
    await app?.close();
    events.stop();
    await listener.close();
  } catch (error) {
    exitCode = 1;
    app?.log.error({ err: error }, 'Error while closing the server');
  } finally {
    await prisma.$disconnect().catch(() => {
      exitCode = 1;
    });
    process.exit(exitCode);
  }
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

listener.on('disconnect', (error) => app?.log.warn({ err: error }, 'Live updates connection lost; reconnecting'));
listener.on('connect', ({ reconnect }) => {
  if (reconnect) app?.log.info('Live updates connection restored');
});

try {
  await listener.start();
  app = await buildApp({ prisma, env, events, artifactStore });
  for (const warning of removedEnvWarnings()) app.log.warn(warning);
  await app.listen({ port: env.API_PORT, host: env.API_HOST });
} catch (error) {
  process.stderr.write(`Failed to start: ${error instanceof Error ? error.message : String(error)}\n`);
  await listener.close().catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
}
