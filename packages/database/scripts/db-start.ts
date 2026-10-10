import EmbeddedPostgres from 'embedded-postgres';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dataDir = path.join(repoRoot, '.data', 'pg');
const port = Number(process.env.PGPORT ?? 54329);
const DATABASES = ['ai_company', 'ai_company_test', 'ai_company_e2e'] as const;
const credentials = { host: '127.0.0.1', port, user: 'postgres', password: 'postgres' };

async function canConnect(): Promise<boolean> {
  const client = new pg.Client({ ...credentials, database: 'postgres' });
  try {
    await client.connect();
    await client.end();
    return true;
  } catch {
    return false;
  }
}

async function ensureDatabases(): Promise<void> {
  const client = new pg.Client({ ...credentials, database: 'postgres' });
  await client.connect();
  for (const name of DATABASES) {
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (existing.rowCount === 0) await client.query(`CREATE DATABASE "${name}"`);
  }
  await client.end();
}

if (await canConnect()) {
  await ensureDatabases();
  console.log(`PostgreSQL is already running on port ${port}.`);
  process.exit(0);
}

mkdirSync(path.dirname(dataDir), { recursive: true });
const server = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: credentials.user,
  password: credentials.password,
  port,
  persistent: true,
});

if (!existsSync(path.join(dataDir, 'PG_VERSION'))) await server.initialise();
await server.start();
await ensureDatabases();
console.log(
  `PostgreSQL ready at postgresql://postgres:postgres@127.0.0.1:${port} (databases: ${DATABASES.join(', ')}). Press Ctrl+C to stop.`,
);

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  try {
    await server.stop();
  } catch (error) {
    console.error('Failed to stop PostgreSQL cleanly:', error);
    process.exit(1);
  }
  process.exit(0);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
setInterval(() => undefined, 2 ** 30);
