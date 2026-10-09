import { isIP } from 'node:net';

/**
 * Decide which client IP, if any, the web server tells the API about.
 *
 * What Next.js 16 exposes: nothing about the socket peer to Server Actions or server components. The only hook is
 * that the server fills `x-forwarded-for` from `socket.remoteAddress` using `??=`, i.e. only when the incoming
 * request did not already carry that header. So the header we read via `headers()` is either the true peer (direct
 * connection with no header sent) or whatever the client chose to send. Without a trusted proxy it cannot be told
 * apart, so it must not be trusted.
 *
 * Choice:
 * - `trustProxy = false` (default): return undefined. Nothing is forwarded, so the API uses its own socket peer
 *   (the web server). A forged header can never reach the API's rate limiter or audit log. Trade-off: until a
 *   proxy is configured, all users share the web server's address, i.e. one auth rate-limit bucket and audit
 *   entries that record the web server's IP.
 * - `trustProxy = true`: the deployment has exactly one trusted reverse proxy that appends the peer it saw. We take
 *   the rightmost entry (the hop that proxy added, which a client cannot influence) and never the leftmost. The
 *   result overwrites `x-forwarded-for` towards the API (never appended), and is dropped if not a valid IP.
 */
export function resolveClientIp(forwardedFor: string | null | undefined, trustProxy: boolean): string | undefined {
  if (!trustProxy || !forwardedFor) return undefined;
  const hops = forwardedFor.split(',');
  const candidate = hops[hops.length - 1]?.trim();
  return candidate && isIP(candidate) !== 0 ? candidate : undefined;
}
