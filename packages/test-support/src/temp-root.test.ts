import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { OWN_PREFIXES, RUN_ROOT_PREFIX, startTempRoot } from './temp-root.ts';

const system = () => mkdtempSync(path.join(tmpdir(), 'system-'));

describe('per-run temp root', () => {
  it('runs tests under this run’s root (TMPDIR set by the global setup)', () => {
    expect(path.basename(tmpdir())).toMatch(new RegExp(`^${RUN_ROOT_PREFIX}`));
  });

  it('removes the root at teardown and fails on an own-prefix entry leaked outside it', async () => {
    const base = system();
    const run = startTempRoot({ systemTmp: base, settleMs: 10 });
    expect(tmpdir()).toBe(run.root);
    mkdtempSync(path.join(tmpdir(), 'aico-artifacts-'));
    mkdirSync(path.join(base, 'aico-leaked-x'));
    await expect(run.teardown()).rejects.toThrow(/left 1 temporary entries.*aico-leaked-x/);
    expect(existsSync(run.root)).toBe(false);
    rmSync(base, { recursive: true, force: true });
  });

  it('ignores other processes’ entries: unknown prefixes, transient files, and pre-existing ones', async () => {
    const base = system();
    mkdirSync(path.join(base, 'aico-artifacts-old'));
    const run = startTempRoot({ systemTmp: base, settleMs: 50 });
    mkdirSync(path.join(base, 'aico-e2e-something'));
    const transient = path.join(base, 'aico-artifacts-tmp');
    mkdirSync(transient);
    setTimeout(() => rmSync(transient, { recursive: true, force: true }), 10);
    await expect(run.teardown()).resolves.toBeUndefined();
    rmSync(base, { recursive: true, force: true });
  });

  it('never counts entries a worker on the same host creates in production (CR-12)', async () => {
    for (const prefix of ['aico-run-', 'aico-github-template-', 'aico-template-index-']) expect(OWN_PREFIXES).not.toContain(prefix);
    const base = system();
    const run = startTempRoot({ systemTmp: base, settleMs: 10 });
    mkdirSync(path.join(base, 'aico-run-abc123'));
    await expect(run.teardown()).resolves.toBeUndefined();
    rmSync(base, { recursive: true, force: true });
  });

  it('only warns when another test run was active at the same time', async () => {
    const base = system();
    const run = startTempRoot({ systemTmp: base, settleMs: 10, warn: (m) => warnings.push(m) });
    const warnings: string[] = [];
    mkdirSync(path.join(base, `${RUN_ROOT_PREFIX}other`));
    mkdirSync(path.join(base, 'aico-leaked-y'));
    await expect(run.teardown()).resolves.toBeUndefined();
    expect(warnings[0]).toMatch(/another test run was active/);
    rmSync(base, { recursive: true, force: true });
  });
});
