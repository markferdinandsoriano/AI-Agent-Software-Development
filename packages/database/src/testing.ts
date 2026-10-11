import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

/** The repository root and its `.data` directory (development and e2e state). */
const repoRoot = path.resolve(packageDir, '..', '..');
const repoDataDir = path.join(repoRoot, '.data');

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Wipes an artifact store directory used by tests or e2e (A-8: `<repo>/.data/artifacts-e2e`). Like resetDatabase, it
 * refuses anything that is not clearly a throwaway root (S6): the path must be absolute, inside `<repo>/.data` or the
 * OS temp directory, not a symbolic link, and its last segment must end in `-e2e` or `-test`. The worker recreates
 * the directory (0700) at startup.
 */
export function resetArtifactDirectory(dir: string): void {
  if (!path.isAbsolute(dir)) throw new Error('Refusing to reset an artifact directory given as a relative path.');
  const resolved = path.resolve(dir);
  const name = path.basename(resolved);
  if (!name.endsWith('-e2e') && !name.endsWith('-test')) {
    throw new Error(`Refusing to reset artifact directory "${name}": its name must end with "-e2e" or "-test".`);
  }
  if (![repoDataDir, path.resolve(tmpdir())].some((root) => isInside(root, resolved))) {
    throw new Error('Refusing to reset an artifact directory outside <repo>/.data and the OS temp directory.');
  }
  // Real allowed roots: the repository's real location plus a literal `.data` (never following a symlinked `.data`),
  // and the real OS temp directory.
  const allowedRoots = [path.join(realpathSync(repoRoot), '.data'), realpathSync(tmpdir())];
  const insideAllowed = (candidate: string) => allowedRoots.some((root) => isInside(root, candidate));
  // Re-check on the real path: a symlinked parent (for example `.data`) must not redirect the wipe.
  let realParent: string;
  try {
    realParent = realpathSync(path.dirname(resolved));
  } catch {
    return; // The parent does not exist: nothing to wipe.
  }
  const real = path.join(realParent, name);
  if (!insideAllowed(real)) {
    throw new Error('Refusing to reset an artifact directory whose real path is outside <repo>/.data and the OS temp directory.');
  }
  let isLink = false;
  try {
    isLink = lstatSync(real).isSymbolicLink();
  } catch {
    return; // Nothing to wipe.
  }
  if (isLink) throw new Error('Refusing to reset an artifact directory that is a symbolic link.');
  if (realpathSync(real) !== real || !insideAllowed(realpathSync(real))) {
    throw new Error('Refusing to reset an artifact directory whose real path is outside <repo>/.data and the OS temp directory.');
  }
  rmSync(real, { recursive: true, force: true });
}
