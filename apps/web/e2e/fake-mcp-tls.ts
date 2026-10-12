/**
 * e2e only: an https front for the fake MCP + OAuth server (`pnpm --filter @aico/mcp-client fake-server`, plain http).
 * The platform accepts https MCP server URLs only (`mcpUrlSchema`), so the browser types this front's URL; the worker
 * trusts its self-signed certificate through NODE_EXTRA_CA_CERTS and reaches it as loopback (WORKER_MCP_ALLOW_LOOPBACK).
 *
 * The fake describes itself with its own http origin (OAuth metadata, `resource`, the 401 challenge), and the client
 * checks that the metadata names the URL it connected to. So this front rewrites the fake's origin to its own in
 * responses, and back in requests (path, query and body, plain and URL-encoded). Nothing else is changed.
 *
 * Runs with Node's type stripping (`node e2e/fake-mcp-tls.ts`); configured by FAKE_MCP_TLS_PORT, FAKE_MCP_PORT,
 * FAKE_MCP_TLS_CERT and FAKE_MCP_TLS_KEY (playwright.config.ts).
 */
import { readFileSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { createServer } from 'node:https';

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

const publicPort = Number(env('FAKE_MCP_TLS_PORT'));
const internalPort = Number(env('FAKE_MCP_PORT'));
const internal = `http://127.0.0.1:${internalPort}`;
const external = `https://127.0.0.1:${publicPort}`;

function swap(text: string, from: string, to: string): string {
  return text.split(from).join(to).split(encodeURIComponent(from)).join(encodeURIComponent(to));
}

function readBody(stream: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

const textual = (contentType: string | undefined) => /json|x-www-form-urlencoded|^text\/(plain|html)/i.test(contentType ?? '');

const server = createServer({ cert: readFileSync(env('FAKE_MCP_TLS_CERT')), key: readFileSync(env('FAKE_MCP_TLS_KEY')) }, (req, res) => {
  void (async () => {
    let body = await readBody(req);
    if (body.length > 0 && textual(req.headers['content-type'])) body = Buffer.from(swap(body.toString('utf8'), external, internal));
    const headers: IncomingHttpHeaders = { ...req.headers, host: `127.0.0.1:${internalPort}` };
    delete headers['accept-encoding'];
    delete headers['transfer-encoding'];
    if (body.length > 0 || headers['content-length'] !== undefined) headers['content-length'] = String(body.length);
    const upstream = httpRequest(
      { host: '127.0.0.1', port: internalPort, method: req.method, path: swap(req.url ?? '/', external, internal), headers },
      (response) => {
        const out: IncomingHttpHeaders = { ...response.headers };
        for (const name of ['location', 'www-authenticate'] as const) {
          const value = out[name];
          if (typeof value === 'string') out[name] = swap(value, internal, external);
        }
        if (/text\/event-stream/i.test(response.headers['content-type'] ?? '') || !textual(response.headers['content-type'])) {
          res.writeHead(response.statusCode ?? 502, out);
          response.pipe(res);
          return;
        }
        void readBody(response).then((raw) => {
          const rewritten = Buffer.from(swap(raw.toString('utf8'), internal, external));
          delete out['transfer-encoding'];
          out['content-length'] = String(rewritten.length);
          res.writeHead(response.statusCode ?? 502, out);
          res.end(rewritten);
        });
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    upstream.end(body);
  })();
});

server.listen(publicPort, '127.0.0.1', () => process.stdout.write(`Fake MCP https front on ${external} → ${internal}\n`));
const stop = () => {
  server.close(() => process.exit(0));
  server.closeAllConnections();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
