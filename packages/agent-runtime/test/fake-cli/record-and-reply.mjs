#!/usr/bin/env node
// Stand-in for `claude -p`: records argv, cwd, env and stdin next to itself, then prints a recorded envelope.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const mode = readFileSync(path.join(here, 'mode.txt'), 'utf8').trim();
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (stdin += chunk));
process.stdin.on('end', () => {
  writeFileSync(
    path.join(here, 'record.json'),
    JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), cwdEntries: readdirSync(process.cwd()), env: process.env, stdin }),
  );
  if (mode === 'hang') {
    process.on('SIGTERM', () => writeFileSync(path.join(here, 'sigterm.txt'), 'yes'));
    setInterval(() => undefined, 1000);
    return;
  }
  if (mode === 'flood') {
    setInterval(() => process.stdout.write('x'.repeat(64 * 1024)), 5);
    return;
  }
  if (mode === 'garbage') {
    process.stdout.write('this is not json');
    process.exit(0);
  }
  if (mode === 'fail') {
    process.stderr.write('Not logged in. Please run /login with secret details');
    process.exit(1);
  }
  process.stdout.write(readFileSync(path.join(here, 'envelope.json'), 'utf8'));
  process.exit(mode === 'error-envelope' ? 1 : 0);
});
