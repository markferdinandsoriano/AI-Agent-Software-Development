import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { resetArtifactDirectory } from './testing.ts';

const parent = mkdtempSync(path.join(tmpdir(), 'aico-reset-'));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

describe('resetArtifactDirectory (e2e reset, A-8)', () => {
  it('wipes a -e2e or -test directory', () => {
    for (const name of ['artifacts-e2e', 'artifacts-test']) {
      const dir = path.join(parent, name);
      mkdirSync(path.join(dir, 'org'), { recursive: true });
      writeFileSync(path.join(dir, 'org', 'x.json'), '{}');
      resetArtifactDirectory(dir);
      expect(existsSync(dir)).toBe(false);
    }
    expect(() => resetArtifactDirectory(path.join(parent, 'missing-e2e'))).not.toThrow();
  });

  it('refuses the development root and relative paths', () => {
    const dev = path.join(parent, 'artifacts');
    mkdirSync(dev);
    expect(() => resetArtifactDirectory(dev)).toThrow(/Refusing/);
    expect(existsSync(dev)).toBe(true);
    expect(() => resetArtifactDirectory('artifacts-e2e')).toThrow(/relative/);
  });

  it('refuses paths outside <repo>/.data and the temp directory, traversal and symlinks (S6)', () => {
    expect(() => resetArtifactDirectory('/etc/artifacts-e2e')).toThrow(/outside/);
    expect(() => resetArtifactDirectory(path.join(parent, '..', '..', 'etc', 'artifacts-e2e'))).toThrow(/outside/);
    const target = path.join(parent, 'precious');
    mkdirSync(target);
    writeFileSync(path.join(target, 'keep.json'), '{}');
    const link = path.join(parent, 'linked-e2e');
    symlinkSync(target, link);
    expect(() => resetArtifactDirectory(link)).toThrow(/symbolic link/);
    expect(existsSync(path.join(target, 'keep.json'))).toBe(true);
  });

  it('refuses a wipe redirected by a symlinked parent to a directory outside the allowed roots', () => {
    const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const outside = mkdtempSync(path.join(packageDir, '.reset-target-'));
    try {
      const victim = path.join(outside, 'artifacts-e2e');
      mkdirSync(victim);
      writeFileSync(path.join(victim, 'keep.json'), '{}');
      const fakeData = path.join(parent, 'fake-data');
      symlinkSync(outside, fakeData);
      expect(() => resetArtifactDirectory(path.join(fakeData, 'artifacts-e2e'))).toThrow(/real path is outside/);
      expect(existsSync(path.join(victim, 'keep.json'))).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
