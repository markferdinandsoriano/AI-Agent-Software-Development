// AI Company release gateway (Phase 6, ADR 0015). Platform code, Node built-ins only, copied into every release image
// at /aico/gateway.mjs. It runs in the deployment's pod beside the API: it serves the built web app (web/dist, SPA
// fallback to index.html), proxies /api/* to the API on 127.0.0.1:3000 with the prefix stripped, and answers
// /__aico/health (200 only when it is up, the API's GET /health answers 200 within 2 s and index.html exists).
import { createReadStream, realpathSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const APP_DIR = process.env.AICO_APP_DIR ?? '/app';
const WEB_ROOT = path.join(APP_DIR, 'web', 'dist');
const PORT = Number(process.env.PORT ?? 8080);
const API_PORT = Number(process.env.AICO_API_PORT ?? 3000);
const API_TIMEOUT_MS = 30_000;
const HEALTH_TIMEOUT_MS = 2_000;
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-connection']);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

let webRootReal = null;
function webRoot() {
  if (webRootReal === null) {
    try {
      webRootReal = realpathSync(WEB_ROOT);
    } catch {
      return null;
    }
  }
  return webRootReal;
}

function indexExists() {
  try {
    return statSync(path.join(WEB_ROOT, 'index.html')).isFile();
  } catch {
    return false;
  }
}

function apiHealthy() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: API_PORT, path: '/health', timeout: HEALTH_TIMEOUT_MS }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

function send(res, status, type, body) {
  res.writeHead(status, { 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
  res.end(body);
}

/** A file under web/dist for this URL path, or null (never outside the root: traversal and symlinks are refused). */
function resolveStatic(urlPath) {
  const root = webRoot();
  if (!root) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const candidate = path.resolve(root, `.${path.posix.normalize(`/${decoded}`)}`);
  try {
    const real = realpathSync(candidate);
    const relative = path.relative(root, real);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
    return statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

function serveFile(req, res, file) {
  const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, { 'content-type': type, 'x-content-type-options': 'nosniff' });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

function proxyApi(req, res, target) {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(key)) headers[key] = value;
  const up = http.request({ host: '127.0.0.1', port: API_PORT, method: req.method, path: target, headers, timeout: API_TIMEOUT_MS }, (response) => {
    const out = {};
    for (const [key, value] of Object.entries(response.headers)) if (!HOP_BY_HOP.has(key)) out[key] = value;
    res.writeHead(response.statusCode ?? 502, out);
    response.pipe(res);
  });
  up.on('timeout', () => {
    up.destroy();
    if (!res.headersSent) send(res, 504, 'text/plain; charset=utf-8', 'The API did not answer in time.\n');
  });
  up.on('error', () => {
    if (res.writableEnded) return;
    if (!res.headersSent) send(res, 502, 'text/plain; charset=utf-8', 'The API is not reachable.\n');
    else res.destroy();
  });
  req.pipe(up);
}

const server = http.createServer({ maxHeaderSize: 16 * 1024, requestTimeout: 60_000 }, async (req, res) => {
  const url = req.url ?? '/';
  const pathname = url.split('?')[0] ?? '/';
  if (pathname === '/__aico/health') {
    const ok = indexExists() && (await apiHealthy());
    return send(res, ok ? 200 : 503, 'application/json', JSON.stringify({ status: ok ? 'ok' : 'unavailable' }));
  }
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    const rest = url.slice(4);
    return proxyApi(req, res, rest.startsWith('/') ? rest : `/${rest}`);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed.\n');
  const file = resolveStatic(pathname === '/' ? '/index.html' : pathname);
  if (file) return serveFile(req, res, file);
  const index = resolveStatic('/index.html');
  if (index) return serveFile(req, res, index);
  return send(res, 404, 'text/plain; charset=utf-8', 'Not found.\n');
});

server.listen(PORT, '0.0.0.0');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
