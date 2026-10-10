import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUN_ROOT_PREFIX, startTempRoot } from './temp-root.ts';

describe('per-run temp root', () => {
  it('runs tests under this run’s root (TMPDIR set by the global setup)', () => {
    expect(path.basename(tmpdir())).toMatch(new RegExp(`^${RUN_ROOT_PREFIX}`));
  });

  it('removes the root at teardown and reports entries leaked outside it', () => {
    const system = mkdtempSync(path.join(tmpdir(), 'system-'));
    const run = startTempRoot(system);
    expect(tmpdir()).toBe(run.root);
    mkdtempSync(path.join(tmpdir(), 'aico-inside-'));
    mkdirSync(path.join(system, 'aico-leaked-x'));
    expect(() => run.teardown()).toThrow(/left 1 temporary entries.*aico-leaked-x/);
    expect(existsSync(run.root)).toBe(false);
    rmSync(system, { recursive: true, force: true });
  });
});
