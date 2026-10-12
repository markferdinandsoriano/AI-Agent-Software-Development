import { describe, expect, it } from 'vitest';
import { checkCompatibility, MAX_PACKAGE_JSON_BYTES } from './compatibility.ts';

const manifest = (scripts: Record<string, string>) => JSON.stringify({ name: 'x', scripts });
const npm = { hasPackageLock: true, hasPnpmLock: false, hasYarnLock: false };

describe('linked repository compatibility (C-11, TS-4)', () => {
  it('accepts an npm repository with build and test, and records lint and smoke', () => {
    expect(checkCompatibility({ packageJson: manifest({ build: 'tsc', test: 'vitest', lint: 'eslint .' }), ...npm })).toEqual({
      ok: true,
      capabilities: { lint: true, smoke: false },
      scripts: { build: 'tsc', test: 'vitest', lint: 'eslint .' },
    });
    expect(checkCompatibility({ packageJson: manifest({ build: 'b', test: 't', smoke: 's' }), ...npm })).toMatchObject({ ok: true, capabilities: { lint: false, smoke: true } });
  });

  it('names each incompatibility', () => {
    const cases: [Parameters<typeof checkCompatibility>[0], string][] = [
      [{ packageJson: null, ...npm }, 'no_package_json'],
      [{ packageJson: '{not json', ...npm }, 'package_json_invalid'],
      [{ packageJson: '[]', ...npm }, 'package_json_invalid'],
      [{ packageJson: JSON.stringify({ scripts: ['build'] }), ...npm }, 'package_json_invalid'],
      [{ packageJson: ' '.repeat(MAX_PACKAGE_JSON_BYTES + 1), ...npm }, 'package_json_invalid'],
      [{ packageJson: manifest({ build: 'b', test: 't' }), hasPackageLock: false, hasPnpmLock: false, hasYarnLock: false }, 'no_lockfile'],
      [{ packageJson: manifest({ build: 'b', test: 't' }), hasPackageLock: false, hasPnpmLock: true, hasYarnLock: false }, 'not_npm'],
      [{ packageJson: manifest({ build: 'b', test: 't' }), hasPackageLock: false, hasPnpmLock: false, hasYarnLock: true }, 'not_npm'],
      [{ packageJson: manifest({ test: 't' }), ...npm }, 'missing_script_build'],
      [{ packageJson: manifest({ build: 'b', test: '  ' }), ...npm }, 'missing_script_test'],
    ];
    for (const [input, reason] of cases) expect(checkCompatibility(input), reason).toEqual({ ok: false, reason });
  });

  it('accepts a package-lock.json next to another lockfile (npm decides)', () => {
    expect(checkCompatibility({ packageJson: manifest({ build: 'b', test: 't' }), hasPackageLock: true, hasPnpmLock: true, hasYarnLock: true }).ok).toBe(true);
  });
});
