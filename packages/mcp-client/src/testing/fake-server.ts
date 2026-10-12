import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createFakeOAuth, type FakeOAuthOptions, type FakeOAuthServer } from './fake-oauth.ts';

/**
 * Test-only (worker tests and the e2e harness): an MCP server on 127.0.0.1 speaking Streamable HTTP (stateless, JSON
 * responses) or, with `legacySseOnly`, the legacy HTTP+SSE transport, with optional bearer or OAuth protection
 * (`./fake-oauth.ts`). Records every tool call so tests can prove that no request reached it.
 */

export interface FakeTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  /** Annotations: `readOnlyHint` / `destructiveHint`. */
  readOnly?: boolean;
  destructive?: boolean;
  /** Returns the tool's JSON result (sent as text content), or throws to make an `isError` result. */
  handler?: (args: Record<string, unknown>) => unknown;
}

export interface FakeMcpServerOptions {
  tools: FakeTool[];
  /** A static bearer token the MCP endpoint requires. */
  requireToken?: string;
  /** Only the legacy HTTP+SSE transport (the initialize POST gets 405). */
  legacySseOnly?: boolean;
  /** Protect the endpoint with an OAuth authorization server on the same origin (tokens it issued are accepted). */
  oauth?: FakeOAuthOptions;
  /** tools/list page size (cursor pagination). Default 100. */
  toolsPageSize?: number;
  /** Default 0 (any free port). */
  port?: number;
  /** Default 127.0.0.1. */
  host?: string;
  /** Path of the MCP endpoint. Default `/mcp`. */
  path?: string;
  serverName?: string;
}

export interface FakeToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface FakeMcpServer {
  /** The MCP endpoint URL. */
  readonly url: string;
  readonly origin: string;
  /** Tool calls in order. */
  readonly calls: FakeToolCall[];
  /** Every HTTP request to the MCP endpoint (authorized or not). */
  readonly requests: { method: string; authorized: boolean }[];
  /** HTTP requests whose response is not closed yet (a client that aborts closes its request). */
  readonly inFlight: number;
  readonly oauth: FakeOAuthServer | null;
  setTools(tools: FakeTool[]): void;
  /** Change the static token (rotations in tests). */
  setRequireToken(token: string | undefined): void;
  close(): Promise<void>;
}

const LEGACY_MESSAGES_PATH = '/messages';

async function readJson(req: IncomingMessage, max = 4 * 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new Error('body too large');
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text === '' ? undefined : (JSON.parse(text) as unknown);
}

export function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const json = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }).end(json);
}

export async function startFakeMcpServer(options: FakeMcpServerOptions): Promise<FakeMcpServer> {
  let tools = options.tools;
  let requireToken = options.requireToken;
  const calls: FakeToolCall[] = [];
  const requests: { method: string; authorized: boolean }[] = [];
  const mcpPath = options.path ?? '/mcp';
  const pageSize = options.toolsPageSize ?? 100;
  const legacySessions = new Map<string, SSEServerTransport>();
  let origin = '';
  let oauth: FakeOAuthServer | null = null;

  const buildServer = (): Server => {
    const server = new Server({ name: options.serverName ?? 'fake-mcp', version: '1.2.3' }, { capabilities: { tools: { listChanged: false } } });
    server.setRequestHandler(ListToolsRequestSchema, (request) => {
      const start = request.params?.cursor ? Number(request.params.cursor) : 0;
      const page = tools.slice(start, start + pageSize);
      const next = start + pageSize < tools.length ? String(start + pageSize) : undefined;
      return {
        tools: page.map((tool) => ({
          name: tool.name,
          ...(tool.title !== undefined ? { title: tool.title } : {}),
          ...(tool.description !== undefined ? { description: tool.description } : {}),
          inputSchema: (tool.inputSchema ?? { type: 'object', properties: {} }) as { type: 'object' },
          annotations: {
            ...(tool.readOnly !== undefined ? { readOnlyHint: tool.readOnly } : {}),
            ...(tool.destructive !== undefined ? { destructiveHint: tool.destructive } : {}),
          },
        })),
        ...(next !== undefined ? { nextCursor: next } : {}),
      };
    });
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      calls.push({ name: request.params.name, args });
      const tool = tools.find((candidate) => candidate.name === request.params.name);
      if (!tool) return { isError: true, content: [{ type: 'text', text: `Unknown tool ${request.params.name}` }] };
      try {
        const result = await tool.handler?.(args);
        return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result ?? null) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'Tool failed' }] };
      }
    });
    return server;
  };

  const authorized = (req: IncomingMessage): boolean => {
    if (requireToken === undefined && oauth === null) return true;
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
    if (token === null) return false;
    if (requireToken !== undefined && token === requireToken) return true;
    return oauth?.acceptsAccessToken(token) ?? false;
  };

  const unauthorized = (res: ServerResponse) => {
    const named = options.oauth && options.oauth.protectedResourceMetadata !== false && options.oauth.challengeWithMetadata !== false;
    const challenge = named ? `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${mcpPath}"` : 'Bearer';
    send(res, 401, { error: 'invalid_token' }, { 'www-authenticate': challenge });
  };

  const handleMcp = async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    const ok = authorized(req);
    requests.push({ method: req.method ?? 'GET', authorized: ok });
    if (!ok) {
      await readJson(req).catch(() => undefined);
      unauthorized(res);
      return;
    }
    if (options.legacySseOnly) {
      if (url.pathname === mcpPath && req.method === 'GET') {
        const transport = new SSEServerTransport(LEGACY_MESSAGES_PATH, res);
        legacySessions.set(transport.sessionId, transport);
        transport.onclose = () => legacySessions.delete(transport.sessionId);
        await buildServer().connect(transport);
        return;
      }
      if (url.pathname === LEGACY_MESSAGES_PATH && req.method === 'POST') {
        const transport = legacySessions.get(url.searchParams.get('sessionId') ?? '');
        if (!transport) {
          send(res, 404, { error: 'unknown session' });
          return;
        }
        await transport.handlePostMessage(req, res, await readJson(req));
        return;
      }
      send(res, 405, { error: 'method not allowed' }, { allow: 'GET' });
      return;
    }
    if (req.method !== 'POST') {
      send(res, 405, { error: 'method not allowed' }, { allow: 'POST' });
      return;
    }
    const body = await readJson(req);
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  };

  let inFlight = 0;
  const http = createServer((req, res) => {
    inFlight++;
    res.once('close', () => inFlight--);
    const url = new URL(req.url ?? '/', 'http://fake.invalid');
    const route = async () => {
      if (url.pathname === '/health') {
        send(res, 200, { ok: true });
        return;
      }
      if (oauth && (await oauth.handle(req, res, url))) return;
      if (url.pathname === mcpPath || (options.legacySseOnly && url.pathname === LEGACY_MESSAGES_PATH)) {
        await handleMcp(req, res, url);
        return;
      }
      send(res, 404, { error: 'not found' });
    };
    route().catch(() => {
      if (!res.headersSent) send(res, 500, { error: 'server_error' });
      else res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port ?? 0, options.host ?? '127.0.0.1', () => resolve());
  });
  const address = http.address() as AddressInfo;
  const host = address.family === 'IPv6' ? `[${address.address}]` : address.address;
  origin = `http://${host}:${address.port}`;
  if (options.oauth) oauth = createFakeOAuth({ ...options.oauth, origin, resource: `${origin}${mcpPath}` });

  return {
    url: `${origin}${mcpPath}`,
    origin,
    calls,
    requests,
    get inFlight() {
      return inFlight;
    },
    oauth,
    setTools(next) {
      tools = next;
    },
    setRequireToken(token) {
      requireToken = token;
    },
    async close() {
      for (const transport of legacySessions.values()) await transport.close().catch(() => undefined);
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

/** A stable random id (tests that need distinct values). */
export function fakeId(): string {
  return randomUUID();
}
