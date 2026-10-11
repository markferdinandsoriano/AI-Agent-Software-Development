import type { NextConfig } from 'next';

const isDev = process.env.NODE_ENV !== 'production';

/**
 * Same-origin only: no third-party script, style, font, image or connect origins.
 *
 * Trade-off: Next.js hydration and next-themes each emit small inline scripts, and sonner and Radix inject inline
 * styles. A static header cannot carry a per-request nonce, so `script-src` allows 'unsafe-inline' (inline script
 * only; every external script must still come from this origin). `'unsafe-eval'` is dev-only (React debugging).
 * Moving to nonces means generating one per request in `proxy.ts`; that is a possible later hardening.
 * Pages are only ever rendered with React text nodes (never raw HTML), which is the primary XSS defence.
 */
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ['upgrade-insecure-requests']),
].join('; ');

const TOKEN_SOURCES = ['/invite/:path+', '/login', '/signup'];
const NORMAL_SOURCE = '/:path((?!invite/|login/?$|signup/?$).*)';

const securityHeaders = (referrerPolicy: string) => [
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: referrerPolicy },
];

const nextConfig: NextConfig = {
  // `pnpm e2e` builds and serves from its own directory so it cannot collide with a dev or review build in `.next`.
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  transpilePackages: ['@aico/shared', '@aico/ui'],
  poweredByHeader: false,
  agentRules: false,
  async redirects() {
    // Phase 7 (REQ-39, ux §2.2): Budget and Usage became Usage. `permanent` answers 308, and the query (`?range=`) is
    // passed through unchanged.
    return [{ source: '/budget', destination: '/usage', permanent: true }];
  },
  // Metadata never streams. A streamed <title> is keyed per request, so each refresh or server action (a live update,
  // Pause) unmounts the old one and the document has no title until generateMetadata resolves again (WCAG 2.4.2).
  // Blocking keeps the old title until the new one is ready, at the cost of the shell waiting for generateMetadata.
  htmlLimitedBots: /.*/,
  async headers() {
    return [
      {
        // Every route except the ones below. Excluding them here (instead of overriding later) keeps exactly one
        // Referrer-Policy value per response.
        source: NORMAL_SOURCE,
        headers: securityHeaders('strict-origin-when-cross-origin'),
      },
      // /invite/* carries the invitation token in its path; /login and /signup carry it in `?next=`. A full-URL
      // Referer from any of them (even same-origin) would leak it.
      ...TOKEN_SOURCES.map((source) => ({ source, headers: securityHeaders('no-referrer') })),
    ];
  },
};

export default nextConfig;
