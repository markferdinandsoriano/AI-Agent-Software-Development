#!/usr/bin/env node
// Stand-in for `claude -p` and `codex exec`: records argv, cwd, env and stdin next to itself, then replies as told by
// mode.txt. `stdout.txt` is printed as the CLI's stdout (stream-json or Codex JSONL); `answer.txt`, when present, is
// written to the `-o <file>` path (Codex's last message). `codex debug models` prints `catalog.json`.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const read = (name) => readFileSync(path.join(here, name), 'utf8');
// stdout.txt as is, or (older tests) envelope.json as the one `result` line of a stream-json run.
const stdoutText = () =>
  existsSync(path.join(here, 'stdout.txt')) ? read('stdout.txt') : `${JSON.stringify({ type: 'result', ...JSON.parse(read('envelope.json')) })}\n`;

if (argv[0] === 'debug' && argv[1] === 'models') {
  writeFileSync(path.join(here, 'catalog-env.json'), JSON.stringify(process.env));
  process.stdout.write(
    existsSync(path.join(here, 'catalog.json'))
      ? read('catalog.json')
      : '{"models":[{"slug":"gpt-5.6-terra","multi_agent_version":"v2","include_skills_usage_instructions":true}]}',
  );
  process.exit(0);
}

const mode = read('mode.txt').trim();
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (stdin += chunk));
process.stdin.on('end', () => {
  const outIndex = argv.indexOf('-o');
  const schemaIndex = argv.indexOf('--output-schema');
  const catalogEntry = argv.find((a) => a.startsWith('model_catalog_json='));
  const catalogFile = catalogEntry ? JSON.parse(catalogEntry.slice('model_catalog_json='.length)) : null;
  writeFileSync(
    path.join(here, 'record.json'),
    JSON.stringify({
      argv,
      cwd: process.cwd(),
      cwdEntries: readdirSync(process.cwd()),
      env: process.env,
      stdin,
      schema: schemaIndex >= 0 && existsSync(argv[schemaIndex + 1]) ? JSON.parse(readFileSync(argv[schemaIndex + 1], 'utf8')) : null,
      catalog: catalogFile && existsSync(catalogFile) ? JSON.parse(readFileSync(catalogFile, 'utf8')) : null,
    }),
  );
  if (mode === 'hang') {
    process.on('SIGTERM', () => writeFileSync(path.join(here, 'sigterm.txt'), 'yes'));
    setInterval(() => undefined, 1000);
    return;
  }
  if (mode === 'fork-hang') {
    // A grandchild in the same process group that ignores SIGTERM: only a group SIGKILL ends it.
    const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: 'ignore' });
    writeFileSync(path.join(here, 'grandchild.pid'), String(child.pid));
    process.on('SIGTERM', () => process.exit(143));
    setInterval(() => undefined, 1000);
    return;
  }
  if (mode === 'lines-then-hang') {
    // Prints stdout.txt (for example a rejected rate_limit_event), then waits like a CLI retrying.
    process.on('SIGTERM', () => writeFileSync(path.join(here, 'sigterm.txt'), 'yes'));
    process.stdout.write(stdoutText());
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
  if (outIndex >= 0 && existsSync(path.join(here, 'answer.txt'))) writeFileSync(argv[outIndex + 1], read('answer.txt'));
  // Exit only once the write is flushed: a large reply would otherwise be cut off at the pipe.
  process.stdout.write(stdoutText(), () => process.exit(mode === 'exit-1' || mode === 'error-envelope' ? 1 : 0));
});
