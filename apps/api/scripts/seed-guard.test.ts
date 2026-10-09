import { describe, expect, it } from 'vitest';
import { assertSeedAllowed } from './seed-guard.ts';

describe('assertSeedAllowed', () => {
  it('allows loopback databases and the default URL', () => {
    expect(() => assertSeedAllowed({})).not.toThrow();
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
      expect(() => assertSeedAllowed({ DATABASE_URL: `postgresql://u:p@${host}:5432/db` })).not.toThrow();
    }
  });
  it('refuses production', () => {
    expect(() => assertSeedAllowed({ NODE_ENV: 'production' })).toThrow(/production/);
    expect(() => assertSeedAllowed({ NODE_ENV: 'production', SEED_ALLOW_REMOTE: '1' })).toThrow(/production/);
  });
  it('refuses remote hosts unless overridden', () => {
    const DATABASE_URL = 'postgresql://u:p@db.example.com:5432/db';
    expect(() => assertSeedAllowed({ DATABASE_URL })).toThrow(/db\.example\.com/);
    expect(() => assertSeedAllowed({ DATABASE_URL, SEED_ALLOW_REMOTE: '1' })).not.toThrow();
  });
  it('refuses an unparseable URL', () => {
    expect(() => assertSeedAllowed({ DATABASE_URL: 'nonsense' })).toThrow(/not a valid URL/);
  });
});
