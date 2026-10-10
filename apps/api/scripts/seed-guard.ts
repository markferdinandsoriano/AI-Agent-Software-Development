const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
/** pg-connection-string lets these query parameters override the host in the URL. */
const HOST_OVERRIDE_PARAMS = ['host', 'hostaddr', 'service'];

/** Throws unless seeding the dev account is safe for the given environment. */
export function assertSeedAllowed(env: { NODE_ENV?: string; DATABASE_URL?: string; SEED_ALLOW_REMOTE?: string }): void {
  if (env.NODE_ENV?.toLowerCase() === 'production') throw new Error('Refusing to seed: NODE_ENV is production.');
  if (env.SEED_ALLOW_REMOTE === '1' || !env.DATABASE_URL) return;
  let url: URL;
  try {
    url = new URL(env.DATABASE_URL);
  } catch {
    throw new Error('Refusing to seed: DATABASE_URL is not a valid URL.');
  }
  const remote = 'Set SEED_ALLOW_REMOTE=1 to override.';
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error(`Refusing to seed non-local database host "${url.hostname}". ${remote}`);
  }
  for (const param of HOST_OVERRIDE_PARAMS) {
    for (const value of url.searchParams.getAll(param)) {
      if (!LOOPBACK_HOSTS.has(value)) {
        throw new Error(`Refusing to seed: DATABASE_URL overrides the host with "${param}=${value}". ${remote}`);
      }
    }
  }
}
