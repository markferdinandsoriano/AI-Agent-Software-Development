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

const securityHeaders = (referrerPolicy: string) => [
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: referrerPolicy },
];

const nextConfig: NextConfig = {
  transpilePackages: ['@aico/shared', '@aico/ui'],
  poweredByHeader: false,
  agentRules: false,
  async headers() {
    return [
      {
        // Every route except /invite/*, which carries a credential in its path and must never leak it through Referer.
        // Excluding it here (instead of overriding later) keeps exactly one Referrer-Policy value per response.
        source: '/:path((?!invite/).*)',
        headers: securityHeaders('strict-origin-when-cross-origin'),
      },
      { source: '/invite/:token', headers: securityHeaders('no-referrer') },
    ];
  },
};

export default nextConfig;
