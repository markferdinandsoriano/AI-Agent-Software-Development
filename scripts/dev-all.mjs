#!/usr/bin/env node
/**
 * `pnpm dev:all`: one command for local development.
 *   1. starts the embedded PostgreSQL (or reuses one already running) and waits until it accepts connections;
 *   2. regenerates the Prisma client;
 *   3. applies the migrations to the dev database (`prisma migrate deploy`: non-interactive, never creates migrations;
 *      use `pnpm db:migrate` to create one after a schema change);
 *   4. seeds the development owner, organization and agents (idempotent);
 *   5. runs the API, web and worker in watch mode (`pnpm dev`).
 * Ctrl+C stops the servers, then PostgreSQL if this command started it. `--setup-only` stops after step 4.
 *
 * Plain Node (no dependencies), so it runs before anything is installed or generated.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const setupOnly = process.argv.includes('--setup-only');

// The API, worker and seed read the repo-root .env; load it here too (without overriding variables already set) so
// migrations, seed and servers all use the same database.
const envFile = path.join(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const port = Number(process.env.PGPORT ?? 54329);
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

const log = (message) => console.log(`\x1b[36m[dev:all]\x1b[0m ${message}`);
const fail = (message) => {
  console.error(`\x1b[31m[dev:all]\x1b[0m ${message}`);
};

/** Runs a pnpm script to completion, streaming its output; rejects with the step name on a non-zero exit. */
function run(step, args) {
  log(`${step}…`);
  return new Promise((resolve, reject) => {
    const child = spawn(pnpm, args, { cwd: root, stdio: 'inherit', env: process.env });
    child.on('error', reject);
    child.on('exit', (code, signal) => (code === 0 ? resolve() : reject(new Error(`${step} failed (${signal ?? `exit ${code}`}).`))));
  });
}

/** True once PostgreSQL accepts TCP connections on 127.0.0.1:<port>. */
function portOpen() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => (socket.destroy(), resolve(true)));
    socket.once('error', () => resolve(false));
    socket.setTimeout(1_000, () => (socket.destroy(), resolve(false)));
  });
}

/**
 * Long-running children get their own process group, so stopping one stops everything it started (pnpm → sh → tsx →
 * node → postgres): a signal to pnpm alone would leave PostgreSQL running.
 */
const spawnGroup = (args) => spawn(pnpm, args, { cwd: root, stdio: 'inherit', env: process.env, detached: process.platform !== 'win32' });
const signalGroup = (child, signal) => {
  try {
    if (process.platform === 'win32') child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {
    // already gone
  }
};

let db = null; // the db:start process, only while it runs PostgreSQL for us
let dev = null;
let stopping = false;

/** Stops the servers, then PostgreSQL (SIGINT lets embedded-postgres shut down cleanly), then exits. */
async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const [name, child] of [
    ['servers', dev],
    ['PostgreSQL', db],
  ]) {
    if (!child || child.exitCode !== null || child.signalCode !== null) continue;
    log(`Stopping ${name}…`);
    const exited = new Promise((resolve) => child.once('exit', resolve));
    signalGroup(child, 'SIGINT');
    const timer = setTimeout(() => signalGroup(child, 'SIGKILL'), 15_000);
    await exited;
    clearTimeout(timer);
  }
  process.exit(code);
}
process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

try {
  // 1. PostgreSQL: db:start exits at once when one is already running (after creating any missing database), and
  //    otherwise keeps running as the server, so it is started in the background and the port is polled.
  log(`Starting PostgreSQL on port ${port}…`);
  const reused = await portOpen();
  db = spawnGroup(['db:start']);
  const dbExit = new Promise((resolve) => db.once('exit', (code) => resolve(code)));
  if (reused) {
    const code = await dbExit;
    if (code !== 0) throw new Error('db:start could not prepare the databases on the running PostgreSQL.');
    db = null; // not ours to stop
  } else {
    const deadline = Date.now() + 120_000;
    for (;;) {
      if (db.exitCode !== null) throw new Error(`db:start exited (code ${db.exitCode}) before PostgreSQL was ready.`);
      if (await portOpen()) break;
      if (Date.now() > deadline) throw new Error(`PostgreSQL did not accept connections on port ${port} within 2 minutes.`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    // The port opens before db:start has created the databases; give it until its ready line (a short, bounded wait).
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }

  // 2–4. Prisma client, migrations, seed.
  await run('Generating the Prisma client', ['db:generate']);
  await run('Applying migrations to the dev database', ['--filter', '@aico/database', 'db:deploy']);
  await run('Seeding development data', ['db:seed']);

  if (setupOnly) {
    log('Setup done.' + (db ? ' PostgreSQL keeps running; press Ctrl+C to stop it.' : ''));
    if (!db) process.exit(0);
  } else {
    // 5. API, web and worker in watch mode.
    log('Starting the API, web and worker (Ctrl+C stops everything)…');
    dev = spawnGroup(['dev']);
    dev.on('exit', (code) => {
      if (!stopping) {
        fail(`The dev servers exited (code ${code}).`);
        void shutdown(code ?? 1);
      }
    });
  }
  db?.on('exit', (code) => {
    if (!stopping) {
      fail(`PostgreSQL stopped unexpectedly (code ${code}).`);
      void shutdown(1);
    }
  });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
  await shutdown(1);
}
