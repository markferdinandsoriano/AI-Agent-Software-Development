import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const port = process.env.PGPORT ?? '54329';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? `postgresql://postgres:postgres@127.0.0.1:${port}/ai_company_test`;
export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? `postgresql://postgres:postgres@127.0.0.1:${port}/ai_company_e2e`;

export async function resetDatabase(url: string): Promise<void> {
  const databaseName = new URL(url).pathname.slice(1);
  if (!databaseName.endsWith('_test') && !databaseName.endsWith('_e2e')) {
    throw new Error(
      `Refusing to reset database "${databaseName}": resetDatabase only runs against databases whose name ends with "_test" or "_e2e".`,
    );
  }
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
  } catch (error) {
    throw new Error(
      `Cannot connect to the test database (${new URL(url).pathname.slice(1)}). Start PostgreSQL with "pnpm db:start" in another terminal.`,
      { cause: error },
    );
  }
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
  } finally {
    await client.end();
  }
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: packageDir,
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
}
