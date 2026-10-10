import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';

/**
 * A vitest global setup (test-only): every temporary directory a test run creates goes under one per-run root, removed
 * at teardown. It points TMPDIR at the root before any test worker starts, so `os.tmpdir()` (and child processes such
 * as git, podman or a fake CLI) use it. Teardown then fails the run when new `aico-*` entries appeared directly in the
 * system temp directory, which means some code bypassed `os.tmpdir()`: a leak to fix.
 */
export const RUN_ROOT_PREFIX = 'aico-test-run-';

function aicoEntries(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => name.startsWith('aico-') && !name.startsWith(RUN_ROOT_PREFIX));
  } catch {
    return [];
  }
}

export function startTempRoot(systemTmp = process.env.TMPDIR && !path.basename(process.env.TMPDIR).startsWith(RUN_ROOT_PREFIX) ? process.env.TMPDIR : '/tmp'): {
  root: string;
  teardown: () => void;
} {
  const base = realpathSync(systemTmp);
  const before = new Set(aicoEntries(base));
  const root = mkdtempSync(path.join(base, RUN_ROOT_PREFIX));
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = root;
  return {
    root,
    teardown: () => {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      const leaked = aicoEntries(base).filter((name) => !before.has(name));
      if (leaked.length > 0) {
        throw new Error(`The tests left ${leaked.length} temporary entries in ${base} (outside the run root): ${leaked.slice(0, 5).join(', ')}`);
      }
    },
  };
}

/** Default export for `globalSetup`: returns the teardown. */
export default function setup(): () => void {
  return startTempRoot().teardown;
}
