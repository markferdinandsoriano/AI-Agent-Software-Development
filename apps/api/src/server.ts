import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPrismaClient } from '@aico/database';
import { buildApp } from './app.ts';
import { type Env, loadEnv } from './env.ts';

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
let shuttingDown = false;
let app: Awaited<ReturnType<typeof buildApp>> | undefined;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  setTimeout(() => process.exit(1), 10_000).unref();
  let exitCode = 0;
  try {
    app?.log.info({ signal }, 'Shutting down');
    await app?.close();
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

try {
  app = await buildApp({ prisma, env });
  await app.listen({ port: env.API_PORT, host: env.API_HOST });
} catch (error) {
  process.stderr.write(`Failed to start: ${error instanceof Error ? error.message : String(error)}\n`);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
}
