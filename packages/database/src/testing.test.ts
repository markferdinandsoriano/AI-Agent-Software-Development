import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
});
