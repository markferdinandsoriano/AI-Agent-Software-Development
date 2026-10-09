const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Throws unless seeding the dev account is safe for the given environment. */
export function assertSeedAllowed(env: { NODE_ENV?: string; DATABASE_URL?: string; SEED_ALLOW_REMOTE?: string }): void {
  if (env.NODE_ENV === 'production') throw new Error('Refusing to seed: NODE_ENV is production.');
  if (env.SEED_ALLOW_REMOTE === '1' || !env.DATABASE_URL) return;
  let host: string;
  try {
    host = new URL(env.DATABASE_URL).hostname;
  } catch {
    throw new Error('Refusing to seed: DATABASE_URL is not a valid URL.');
  }
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`Refusing to seed non-local database host "${host}". Set SEED_ALLOW_REMOTE=1 to override.`);
  }
}
