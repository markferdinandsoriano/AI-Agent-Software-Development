import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The e2e ports, each overridable by environment so two e2e runs on one host (another worktree, another session) never
 * meet: E2E_WEB_PORT, E2E_API_PORT, E2E_WORKER_PORT and E2E_FAKE_MCP_PORT (with E2E_DATABASE_URL, read by
 * `@aico/database/testing`). Every URL the config and the specs use derives from them. `reuseExistingServer` stays
 * false, so a port already taken fails the run instead of attaching to somebody else's server.
 */
function port(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65_535) throw new Error(`${name} must be a TCP port, got "${raw}"`);
  return value;
}

export const WEB_PORT = port('E2E_WEB_PORT', 3100);
export const API_PORT = port('E2E_API_PORT', 4100);
export const WORKER_PORT = port('E2E_WORKER_PORT', 4200);
/** The fake MCP + OAuth server (plain http, `@aico/mcp-client` fake-server). */
export const FAKE_MCP_PORT = port('E2E_FAKE_MCP_PORT', 4310);
/** Its https front (`fake-mcp-tls.ts`): the platform only accepts https server URLs. Default: the fake's port + 1. */
export const FAKE_MCP_TLS_PORT = port('E2E_FAKE_MCP_TLS_PORT', FAKE_MCP_PORT + 1);

/** The browser's origin (also the API's and worker's WEB_ORIGIN, so invitation links and OAuth redirects match it). */
export const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;
export const API_URL = `http://127.0.0.1:${API_PORT}`;

/** The static bearer token the fake MCP server accepts. */
export const FAKE_MCP_TOKEN = 'e2e-clickup-token-0001';
export const FAKE_MCP_INTERNAL_ORIGIN = `http://127.0.0.1:${FAKE_MCP_PORT}`;
export const FAKE_MCP_PUBLIC_ORIGIN = `https://127.0.0.1:${FAKE_MCP_TLS_PORT}`;
/** What a person types into Add server: the https front of the fake. */
export const FAKE_MCP_URL = `${FAKE_MCP_PUBLIC_ORIGIN}/mcp`;

/** An escaped regular expression for a URL prefix (invitation links and the like). */
export const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The self-signed certificate of the fake's https front (IP SAN 127.0.0.1), in this worktree's `.data`. The worker
 * trusts it through NODE_EXTRA_CA_CERTS; the browser context of the OAuth test ignores HTTPS errors for it. Created when
 * missing or older than 20 days (it is valid for 30).
 */
const TLS_DIR = fileURLToPath(new URL('../../../.data/mcp-tls-e2e', import.meta.url));
export const FAKE_MCP_TLS_CERT = path.join(TLS_DIR, 'cert.pem');
export const FAKE_MCP_TLS_KEY = path.join(TLS_DIR, 'key.pem');

export function ensureFakeMcpCertificate(): void {
  const fresh = existsSync(FAKE_MCP_TLS_CERT) && existsSync(FAKE_MCP_TLS_KEY) && Date.now() - statSync(FAKE_MCP_TLS_CERT).mtimeMs < 20 * 24 * 60 * 60 * 1000;
  if (fresh) return;
  mkdirSync(TLS_DIR, { recursive: true, mode: 0o700 });
  execFileSync(
    'openssl',
    [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30',
      '-keyout', FAKE_MCP_TLS_KEY, '-out', FAKE_MCP_TLS_CERT,
      '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'pipe' },
  );
}
