// AI Company environment edge (Phase 6, ADR 0015). Platform code, Node built-ins only, mounted read-only into the edge
// container of one environment. It is the only path in: it publishes 127.0.0.1:<port> on the host and forwards HTTP/1.1
// to the current deployment's gateway, whose address the worker writes into the upstream file (replaced atomically).
// It serves only its environment's own origin, `http://<hostname>:<port>` (a per-environment `*.localhost` name, so
// browsers keep each environment's cookies apart): any other Host header is refused before an upstream is contacted,
// which also defeats DNS rebinding (S6-2, S6-12). It strips the platform's session cookie from requests and drops
// Set-Cookie headers that name it or carry a Domain attribute (cookie tossing). Client-supplied forwarding headers
// (`Forwarded`, `X-Forwarded-*`, `X-Real-IP`) are dropped and the edge sets X-Forwarded-Host/-Proto/-For from what it
// knows, so the release never trusts a client's claim about its origin, scheme or address. The request target is forwarded
// in origin-form only: an absolute-form target (`GET http://<host>:<port>/p`) is reduced to its path and query, and is
// refused with 421 when its authority is not this edge's own; any other form (`*`, authority-form, CONNECT) is a 400. It never logs requests or bodies and
// never follows redirects. Its configuration (config.json) is read once at start; the worker recreates the edge when it
// changes (S6-6).
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const RUN_DIR = process.env.AICO_EDGE_DIR ?? '/aico/run';
const PORT = Number(process.env.PORT ?? 8080);
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_HEADER_BYTES = 16 * 1024;
const UPSTREAM_TIMEOUT_MS = Number(process.env.AICO_EDGE_UPSTREAM_TIMEOUT_MS ?? 30_000);
const UPSTREAM_PATTERN = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})$/;
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-connection']);

/** Forwarding headers a client could forge: never passed on (the edge sets its own). */
function isForwardingHeader(key) {
  return key === 'forwarded' || key === 'x-real-ip' || key.startsWith('x-forwarded-');
}

/** The client's address as the edge's socket sees it (IPv4-mapped IPv6 unwrapped); null when unknown. */
function remoteAddress(req) {
  const address = req.socket.remoteAddress;
  if (typeof address !== 'string' || address.length === 0) return null;
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}

function loadConfig() {
  try {
    return JSON.parse(readFileSync(path.join(RUN_DIR, 'config.json'), 'utf8'));
  } catch {
    return {};
  }
}

const CONFIG = loadConfig();

function loadCookieNames() {
  const names = Array.isArray(CONFIG.cookieNames) ? CONFIG.cookieNames.filter((n) => typeof n === 'string' && /^[A-Za-z0-9_-]+$/.test(n)) : [];
  return names.length > 0 ? names : ['aico_session'];
}

/** The one Host this edge answers (`<hostname>:<port>`, lowercase); null (refuse everything) without a valid config. */
function loadAllowedHost() {
  const hostname = typeof CONFIG.hostname === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.localhost$/.test(CONFIG.hostname) ? CONFIG.hostname : null;
  const port = Number.isInteger(CONFIG.port) && CONFIG.port >= 1024 && CONFIG.port <= 65535 ? CONFIG.port : null;
  return hostname && port ? `${hostname}:${port}` : null;
}

const COOKIE_NAMES = new Set(loadCookieNames().map((n) => n.toLowerCase()));
const ALLOWED_HOST = loadAllowedHost();

/** A cookie name the platform owns, case-insensitively and in its __Host-/__Secure- prefixed forms. */
function isPlatformCookie(name) {
  const lower = String(name).trim().toLowerCase().replace(/^__(host|secure)-/, '');
  return COOKIE_NAMES.has(lower);
}

/** The Cookie header without the platform's cookies (null when nothing is left). */
function stripCookieHeader(value) {
  const kept = String(value)
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !isPlatformCookie(part.split('=')[0] ?? ''));
  return kept.length > 0 ? kept.join('; ') : null;
}

/** Set-Cookie values the edge lets through: not naming a platform cookie, no Domain attribute. */
function filterSetCookie(values) {
  return values.filter((value) => {
    const [pair, ...attributes] = String(value).split(';');
    if (isPlatformCookie((pair ?? '').split('=')[0] ?? '')) return false;
    return !attributes.some((attribute) => attribute.trim().toLowerCase().startsWith('domain'));
  });
}

function readUpstream() {
  try {
    const text = readFileSync(path.join(RUN_DIR, 'upstream'), 'utf8').trim();
    const match = UPSTREAM_PATTERN.exec(text);
    return match ? { host: match[1], port: Number(match[2]) } : null;
  } catch {
    return null;
  }
}

const ABSOLUTE_FORM = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([/?][^#]*)?$/;

/**
 * The origin-form target (path and query) to forward, or the status to refuse with: 400 for a target that is neither
 * origin-form nor absolute-form, 421 for an absolute-form target that is not `http://<this edge's host:port>`.
 */
function originFormTarget(url) {
  const target = String(url ?? '');
  if (target.startsWith('/')) return { path: target };
  const match = ABSOLUTE_FORM.exec(target);
  if (!match) return { status: 400 };
  if (match[1].toLowerCase() !== 'http' || match[2].toLowerCase() !== ALLOWED_HOST) return { status: 421 };
  const rest = match[3] ?? '';
  return { path: rest.startsWith('/') ? rest : `/${rest}` };
}

function fail(res, status, message) {
  if (res.writableEnded) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
  res.end(`${message}\n`);
}

const server = http.createServer({ maxHeaderSize: MAX_HEADER_BYTES, requestTimeout: 60_000 }, (req, res) => {
  if (ALLOWED_HOST === null || String(req.headers.host ?? '').trim().toLowerCase() !== ALLOWED_HOST) {
    fail(res, 421, 'Misdirected request.');
    req.resume();
    return;
  }
  const target = originFormTarget(req.url);
  if (target.status) {
    fail(res, target.status, target.status === 421 ? 'Misdirected request.' : 'Bad request target.');
    req.resume();
    return;
  }
  const upstream = readUpstream();
  if (!upstream) return fail(res, 503, 'This environment is not serving a release.');
  const declared = Number(req.headers['content-length'] ?? '0');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    fail(res, 413, 'Request body too large.');
    req.resume();
    return;
  }
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (HOP_BY_HOP.has(key) || key === 'cookie' || isForwardingHeader(key)) continue;
    headers[key] = value;
  }
  // What the edge knows: the one Host it answers (checked above), plain HTTP, and its socket's peer.
  headers['x-forwarded-host'] = ALLOWED_HOST;
  headers['x-forwarded-proto'] = 'http';
  const client = remoteAddress(req);
  if (client) headers['x-forwarded-for'] = client;
  if (req.headers.cookie) {
    const cookie = stripCookieHeader(req.headers.cookie);
    if (cookie) headers.cookie = cookie;
  }
  let finished = false;
  const proxied = http.request({ host: upstream.host, port: upstream.port, method: req.method, path: target.path, headers, timeout: UPSTREAM_TIMEOUT_MS }, (up) => {
    const out = {};
    for (const [key, value] of Object.entries(up.headers)) {
      if (HOP_BY_HOP.has(key)) continue;
      if (key === 'set-cookie') {
        const kept = filterSetCookie(Array.isArray(value) ? value : [value]);
        if (kept.length > 0) out[key] = kept;
        continue;
      }
      out[key] = value;
    }
    res.writeHead(up.statusCode ?? 502, out);
    up.pipe(res);
    up.on('end', () => {
      finished = true;
    });
  });
  proxied.on('timeout', () => {
    proxied.destroy(new Error('timeout'));
    if (!finished) fail(res, 504, 'The release did not answer in time.');
  });
  proxied.on('error', () => {
    if (!finished) fail(res, 502, 'The release is not reachable.');
  });
  let received = 0;
  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > MAX_BODY_BYTES) {
      proxied.destroy(new Error('body too large'));
      fail(res, 413, 'Request body too large.');
      req.destroy();
      return;
    }
    proxied.write(chunk);
  });
  req.on('end', () => proxied.end());
});

// CONNECT (authority-form) is never proxied: answer 400 and close.
server.on('connect', (_req, socket) => {
  socket.end('HTTP/1.1 400 Bad Request\r\ncontent-type: text/plain; charset=utf-8\r\ncontent-length: 20\r\nconnection: close\r\n\r\nBad request target.\n');
});

server.listen(PORT, '0.0.0.0');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
