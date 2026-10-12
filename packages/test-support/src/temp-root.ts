import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * A vitest global setup (test-only): every temporary directory a test run creates goes under one per-run root, removed
 * at teardown. It points TMPDIR at the root before any test worker starts, so `os.tmpdir()` (and child processes that
 * inherit the environment) use it. Teardown then reports entries this run leaked into the system temp directory,
 * i.e. code that bypassed `os.tmpdir()`.
 *
 * Only this run's leaks count (no false failures from other processes): an entry must be new since setup, modified
 * after setup started, still present a moment later (not another process's transient file), and named with one of the
 * prefixes the backend suites use (OWN_PREFIXES). When another suite's run root existed during this run, leaks cannot
 * be attributed, so they are reported as a warning instead of failing the run.
 */
export const RUN_ROOT_PREFIX = 'aico-test-run-';

/**
 * Temp-directory prefixes created only by the backend tests. Add a new one here when you add it in a test. Prefixes
 * production code also uses (`aico-run-` of the claude-cli transport, `aico-github-template-`, `aico-template-index-`)
 * are deliberately absent: a worker running on the same host creates them, and its entries are not this run's leaks.
 */
export const OWN_PREFIXES = [
  'aico-api-artifacts-',
  'aico-api-smoke-',
  'aico-artifacts-',
  'aico-cache-wait-',
  'aico-eng-',
  'aico-fake-cli-',
  'aico-git-it-',
  'aico-reset-',
  'aico-runtime-p4-',
  'aico-sandbox-it-',
  'aico-store-',
  'aico-template-it-',
  'aico-worker-eng-',
  'aico-worker-p4-',
  'aico-worker-smoke-',
  'aico-leaked-',
] as const;

function entries(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

const otherRunRoots = (dir: string, own: string) => entries(dir).filter((name) => name.startsWith(RUN_ROOT_PREFIX) && name !== own);

export interface TempRootOptions {
  systemTmp?: string;
  /** How long to wait before re-checking candidates (transient files of other processes disappear). Default 1 s. */
  settleMs?: number;
  warn?: (message: string) => void;
}

export function startTempRoot(options: TempRootOptions = {}): { root: string; teardown: () => Promise<void> } {
  const configured = process.env.TMPDIR && !path.basename(process.env.TMPDIR).startsWith(RUN_ROOT_PREFIX) ? process.env.TMPDIR : '/tmp';
  const base = realpathSync(options.systemTmp ?? configured);
  const startedAt = Date.now() - 1_000;
  const before = new Set(entries(base));
  const root = mkdtempSync(path.join(base, RUN_ROOT_PREFIX));
  const ownRoot = path.basename(root);
  const concurrentAtStart = otherRunRoots(base, ownRoot).length > 0;
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = root;
  return {
    root,
    teardown: async () => {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      const isCandidate = (name: string) => {
        if (before.has(name) || !OWN_PREFIXES.some((prefix) => name.startsWith(prefix))) return false;
        try {
          return statSync(path.join(base, name)).mtimeMs >= startedAt;
        } catch {
          return false;
        }
      };
      const first = entries(base).filter(isCandidate);
      if (first.length === 0) return;
      await new Promise((resolve) => setTimeout(resolve, options.settleMs ?? 1_000));
      const leaked = entries(base).filter((name) => first.includes(name) && isCandidate(name));
      if (leaked.length === 0) return;
      const message = `The tests left ${leaked.length} temporary entries in ${base} (outside the run root): ${leaked.slice(0, 5).join(', ')}`;
      if (concurrentAtStart || otherRunRoots(base, ownRoot).length > 0) {
        (options.warn ?? console.warn)(`${message} (another test run was active, so they may not be this run's)`);
        return;
      }
      throw new Error(message);
    },
  };
}

/** Default export for `globalSetup`: returns the teardown. */
export default function setup(): () => Promise<void> {
  return startTempRoot().teardown;
}
