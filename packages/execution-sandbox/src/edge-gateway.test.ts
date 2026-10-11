import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { deployScriptsDir } from './deploy-types.ts';

/** The platform edge and gateway scripts (REQ-36, REQ-40, REQ-41, AC-20), run as the node processes they are. */
const scratch = mkdtempSync(path.join(tmpdir(), 'aico-sandbox-it-'));
const children: ChildProcess[] = [];
const servers: http.Server[] = [];
afterAll(async () => {
  for (const child of children) child.kill('SIGKILL');
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
  rmSync(scratch, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function startScript(script: 'edge.mjs' | 'gateway.mjs', env: Record<string, string>, fixedPort?: number): Promise<number> {
  const port = fixedPort ?? (await freePort());
  const child = spawn(process.execPath, [path.join(deployScriptsDir(), script)], { env: { PATH: process.env.PATH, PORT: String(port), ...env }, stdio: 'ignore' });
  children.push(child);
  for (let i = 0; i < 100; i++) {
    const up = await new Promise<boolean>((resolve) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.end();
        resolve(true);
      });
      socket.on('error', () => resolve(false));
    });
    if (up) return port;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${script} did not start`);
}

async function upstream(handler: http.RequestListener): Promise<number> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
  return (server.address() as net.AddressInfo).port;
}

function send(port: number, options: { path?: string; method?: string; headers?: Record<string, string>; body?: Buffer }): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = http.request({ host: '127.0.0.1', port, path: options.path ?? '/', method: options.method ?? 'GET', headers: options.headers }, (res) => {
      answered = true;
      let body = '';
      res.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      res.on('error', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    // A refused oversized request may have its socket closed while the client still writes (after the answer).
    req.on('error', (error) => {
      if (!answered) reject(error);
    });
    req.end(options.body);
  });
}

const HOSTNAME = `${'0123456789abcdef'.repeat(2)}-staging.localhost`;

describe('edge.mjs (REQ-40, REQ-41, AC-20)', () => {
  it('serves only its own hostname and port (S6-2, S6-12): other Host headers are refused before any upstream', async () => {
    const dir = path.join(scratch, 'edge-host');
    mkdirSync(dir);
    const edgePort = await freePort();
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ cookieNames: ['aico_session'], hostname: HOSTNAME, port: edgePort }));
    const hits: string[] = [];
    const a = await upstream((req, res) => {
      hits.push(req.headers.host ?? '');
      res.end('A');
    });
    writeFileSync(path.join(dir, 'upstream'), `127.0.0.1:${a}\n`);
    const edge = await startScript('edge.mjs', { AICO_EDGE_DIR: dir }, edgePort);
    const ok = await send(edge, { headers: { host: `${HOSTNAME}:${edgePort}` } });
    expect(ok).toMatchObject({ status: 200, body: 'A' });
    // Case-insensitive, as browsers may send it.
    expect((await send(edge, { headers: { host: `${HOSTNAME.toUpperCase()}:${edgePort}` } })).status).toBe(200);
    for (const host of [`127.0.0.1:${edgePort}`, `localhost:${edgePort}`, `evil.example:${edgePort}`, HOSTNAME, `${HOSTNAME}:1`, `other-staging.localhost:${edgePort}`, `${HOSTNAME}.evil.example:${edgePort}`]) {
      const refused = await send(edge, { headers: { host } });
      expect(refused.status, host).toBe(421);
      expect(refused.body).not.toContain('A');
    }
    expect(hits).toHaveLength(2);
  });


  it('strips platform cookies, filters Set-Cookie, caps bodies, headers and upstream time, answers 503 without an upstream and follows switches', async () => {
    const dir = path.join(scratch, 'edge');
    mkdirSync(dir);
    const edgePort = await freePort();
    const host = `${HOSTNAME}:${edgePort}`;
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ cookieNames: ['aico_session'], hostname: HOSTNAME, port: edgePort }));
    writeFileSync(path.join(dir, 'upstream'), '');
    const seen: { cookie?: string; path?: string }[] = [];
    const a = await upstream((req, res) => {
      seen.push({ cookie: req.headers.cookie, path: req.url });
      if (req.url === '/hang') return; // never answers
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'http://example.invalid/' });
        return res.end();
      }
      req.resume();
      req.on('end', () => {
        res.setHeader('set-cookie', ['aico_session=y; Path=/', 'AICO_SESSION=y', '__Host-aico_session=y; Path=/; Secure', 't=1; Domain=localhost', 't=1; Path=/']);
        res.end('A');
      });
    });
    const b = await upstream((_req, res) => res.end('B'));
    const edge = await startScript('edge.mjs', { AICO_EDGE_DIR: dir, AICO_EDGE_UPSTREAM_TIMEOUT_MS: '500' }, edgePort);
    const request = (port: number, options: Parameters<typeof send>[1]) => send(port, { ...options, headers: { host, ...options.headers } });

    expect((await request(edge, {})).status).toBe(503);
    writeFileSync(path.join(dir, 'upstream'), `127.0.0.1:${a}\n`);
    const ok = await request(edge, { headers: { cookie: 'aico_session=x; a=1; __Secure-AICO_SESSION=z' } });
    expect(ok.body).toBe('A');
    expect(seen.at(-1)?.cookie).toBe('a=1');
    expect(ok.headers['set-cookie']).toEqual(['t=1; Path=/']);
    const onlyPlatform = await request(edge, { headers: { cookie: 'aico_session=x' } });
    expect(onlyPlatform.status).toBe(200);
    expect(seen.at(-1)?.cookie).toBeUndefined();
    // Redirects are passed back, never followed.
    expect((await request(edge, { path: '/redirect' })).status).toBe(302);
    expect((await request(edge, { method: "POST", body: Buffer.alloc(1024 * 1024 + 1, 0x61), headers: { 'content-type': 'text/plain' } })).status).toBe(413);
    expect((await request(edge, { headers: { 'x-big': 'a'.repeat(17 * 1024) } })).status).toBe(431);
    expect((await request(edge, { path: '/hang' })).status).toBe(504);
    writeFileSync(path.join(dir, 'upstream'), `127.0.0.1:${b}\n`);
    expect((await request(edge, {})).body).toBe('B');
    writeFileSync(path.join(dir, 'upstream'), 'example.com:80\n');
    expect((await request(edge, {})).status).toBe(503);
  });

  it('forwards origin-form targets only: absolute-form is reduced to path and query, other authorities get 421, other forms 400 (QA-2)', async () => {
    const dir = path.join(scratch, 'edge-target');
    mkdirSync(dir);
    const edgePort = await freePort();
    const host = `${HOSTNAME}:${edgePort}`;
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ cookieNames: ['aico_session'], hostname: HOSTNAME, port: edgePort }));
    const paths: string[] = [];
    const app = await upstream((req, res) => {
      paths.push(req.url ?? '');
      res.end('ok');
    });
    writeFileSync(path.join(dir, 'upstream'), `127.0.0.1:${app}\n`);
    const edge = await startScript('edge.mjs', { AICO_EDGE_DIR: dir }, edgePort);
    /** One raw request line (the client libraries normalise targets), answered by status code; 0 when the edge closed without one. */
    const raw = (requestLine: string) =>
      new Promise<number>((resolve) => {
        let data = '';
        const socket = net.connect(edge, '127.0.0.1', () => socket.write(`${requestLine}\r\nHost: ${host}\r\nConnection: close\r\n\r\n`));
        socket.on('data', (chunk: Buffer) => (data += chunk.toString('latin1')));
        socket.on('error', () => undefined);
        socket.on('close', () => resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0)));
      });

    expect(await raw('GET /p?q=1 HTTP/1.1')).toBe(200);
    expect(paths.at(-1)).toBe('/p?q=1');
    expect(await raw(`GET http://${host}/a/b?c=d HTTP/1.1`)).toBe(200);
    expect(paths.at(-1)).toBe('/a/b?c=d');
    expect(await raw(`GET http://${HOSTNAME.toUpperCase()}:${edgePort}?x=1 HTTP/1.1`)).toBe(200);
    expect(paths.at(-1)).toBe('/?x=1');
    expect(await raw(`GET http://${host} HTTP/1.1`)).toBe(200);
    expect(paths.at(-1)).toBe('/');
    const forwarded = paths.length;
    for (const line of ['GET http://evil.example/p HTTP/1.1', `GET http://evil.example:${edgePort}/p HTTP/1.1`, `GET http://${HOSTNAME}/p HTTP/1.1`, `GET https://${host}/p HTTP/1.1`, `GET http://user@${host}/p HTTP/1.1`]) {
      expect(await raw(line), line).toBe(421);
    }
    for (const line of ['OPTIONS * HTTP/1.1', `GET ${host} HTTP/1.1`, `CONNECT ${host} HTTP/1.1`, 'CONNECT evil.example:443 HTTP/1.1']) {
      const status = await raw(line);
      // Node's parser may refuse a malformed target itself (400); never forwarded either way.
      expect(status, line).toBe(400);
    }
    expect(paths).toHaveLength(forwarded);
  });

  it('drops client forwarding headers and sets X-Forwarded-Host, -Proto and -For from what the edge knows', async () => {
    const dir = path.join(scratch, 'edge-forwarded');
    mkdirSync(dir);
    const edgePort = await freePort();
    const host = `${HOSTNAME}:${edgePort}`;
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ cookieNames: ['aico_session'], hostname: HOSTNAME, port: edgePort }));
    let seen: http.IncomingHttpHeaders = {};
    const app = await upstream((req, res) => {
      seen = req.headers;
      res.end('ok');
    });
    writeFileSync(path.join(dir, 'upstream'), `127.0.0.1:${app}\n`);
    const edge = await startScript('edge.mjs', { AICO_EDGE_DIR: dir }, edgePort);
    const forged = {
      host,
      forwarded: 'for=203.0.113.9;proto=https;host=evil.example',
      'x-forwarded-for': '203.0.113.9',
      'x-forwarded-host': 'evil.example',
      'x-forwarded-proto': 'https',
      'x-forwarded-port': '443',
      'x-forwarded-prefix': '/admin',
      'X-Forwarded-Server': 'evil',
      'x-real-ip': '203.0.113.9',
      'x-other': 'kept',
    };
    const res = await send(edge, { headers: forged });
    expect(res.body).toBe('ok');
    expect(seen['x-forwarded-host']).toBe(host);
    expect(seen['x-forwarded-proto']).toBe('http');
    expect(seen['x-forwarded-for']).toBe('127.0.0.1');
    for (const name of ['forwarded', 'x-forwarded-port', 'x-forwarded-prefix', 'x-forwarded-server', 'x-real-ip']) expect(seen[name]).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain('203.0.113.9');
    expect(JSON.stringify(seen)).not.toContain('evil');
    expect(seen['x-other']).toBe('kept');
  });
});

describe('gateway.mjs (REQ-36)', () => {
  it('serves web/dist with an SPA fallback, refuses traversal, proxies /api without its prefix and checks health', async () => {
    const app = path.join(scratch, 'app');
    mkdirSync(path.join(app, 'web', 'dist', 'assets'), { recursive: true });
    writeFileSync(path.join(app, 'web', 'dist', 'index.html'), '<!doctype html><title>App</title>');
    writeFileSync(path.join(app, 'web', 'dist', 'assets', 'app.js'), 'console.log(1)');
    writeFileSync(path.join(scratch, 'secret.txt'), 'secret');
    symlinkSync(path.join(scratch, 'secret.txt'), path.join(app, 'web', 'dist', 'link.txt'));
    let healthy = true;
    const api = await upstream((req, res) => {
      if (req.url === '/health') {
        res.writeHead(healthy ? 200 : 500, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ status: 'ok' }));
      }
      res.end(`api:${req.url}`);
    });
    const gateway = await startScript('gateway.mjs', { AICO_APP_DIR: app, AICO_API_PORT: String(api) });
    const request = send;
    const index = await request(gateway, { path: '/' });
    expect(index.status).toBe(200);
    expect(index.headers['content-type']).toContain('text/html');
    expect((await request(gateway, { path: '/assets/app.js' })).headers['content-type']).toContain('javascript');
    expect((await request(gateway, { path: '/some/route' })).body).toContain('<title>App</title>');
    expect((await request(gateway, { path: '/../secret.txt' })).body).not.toContain('secret');
    expect((await request(gateway, { path: '/%2e%2e/secret.txt' })).body).not.toContain('secret');
    expect((await request(gateway, { path: '/link.txt' })).body).not.toBe('secret');
    expect((await request(gateway, { path: '/api/health' })).body).toBe('{"status":"ok"}');
    expect((await request(gateway, { path: '/api/items?x=1' })).body).toBe('api:/items?x=1');
    expect((await request(gateway, { path: '/api' })).body).toBe('api:/');
    expect((await request(gateway, { path: '/__aico/health' })).status).toBe(200);
    healthy = false;
    expect((await request(gateway, { path: '/__aico/health' })).status).toBe(503);
  });
});
