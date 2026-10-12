import { pathToRegexp } from 'next/dist/compiled/path-to-regexp';
import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config';

async function headersFor(path: string): Promise<Record<string, string>> {
  const rules = (await nextConfig.headers?.()) ?? [];
  const matching = rules.filter((rule) => pathToRegexp(rule.source, [], { sensitive: false, strict: false }).test(path));
  // Exactly one rule may apply, otherwise a path would receive two Referrer-Policy values.
  expect(matching, path).toHaveLength(1);
  return Object.fromEntries((matching[0]?.headers ?? []).map(({ key, value }) => [key, value]));
}

describe('security headers', () => {
  it.each(['/invite/x', '/invite/x/y', '/Invite/x'])('serves no-referrer and the full set on %s', async (path) => {
    const headers = await headersFor(path);
    expect(headers['Referrer-Policy']).toBe('no-referrer');
    expect(headers['Content-Security-Policy']).toContain("default-src 'self'");
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
  });

  it.each(['/login', '/signup', '/login/', '/signup/'])('serves no-referrer on %s (the token travels in ?next=)', async (path) => {
    const headers = await headersFor(path);
    expect(headers['Referrer-Policy']).toBe('no-referrer');
    expect(headers['Content-Security-Policy']).toBeDefined();
  });

  it.each(['/', '/invite', '/invitee/x', '/settings/members', '/loginx'])('keeps strict-origin-when-cross-origin on %s', async (path) => {
    expect((await headersFor(path))['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
  });
});

describe('redirects', () => {
  it('sends the retired /budget to /usage permanently (308, query kept by Next.js)', async () => {
    expect(await nextConfig.redirects?.()).toEqual([{ source: '/budget', destination: '/usage', permanent: true }]);
  });
});
