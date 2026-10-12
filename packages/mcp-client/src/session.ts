import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SseError, SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError as SdkMcpError } from '@modelcontextprotocol/sdk/types.js';
import { McpError } from './errors.ts';
import { createGuardedFetch, type LookupFn } from './guard.ts';

/**
 * One MCP session over Streamable HTTP, falling back to the legacy HTTP+SSE transport when the server refuses the
 * initialize POST (ADR 0019). Every request goes through the outbound guard, pinned to the server's origin. The
 * session is short-lived: open, list or call, close.
 */

export const MCP_LIMITS = {
  connectTimeoutMs: 15_000,
  callTimeoutMs: 30_000,
  /** A response body, or one event of a stream. */
  maxResponseBytes: 2 * 1024 * 1024,
  /** Text content of one tool result. */
  maxToolResultBytes: 1024 * 1024,
  maxTools: 500,
  toolDescriptionMax: 2_000,
  toolInputSchemaMaxBytes: 16_384,
  toolNameMax: 200,
  /** tools/list pages followed at most (a server cycling its cursor cannot hold the job). */
  maxToolPages: 50,
} as const;

export interface McpToolInfo {
  name: string;
  title: string | null;
  description: string | null;
  inputSchema: Record<string, unknown>;
  readOnlyHint: boolean | null;
  destructiveHint: boolean | null;
}

export interface McpToolList {
  tools: McpToolInfo[];
  /** The server listed more than `maxTools`. */
  truncated: boolean;
}

export interface McpServerInfo {
  name: string | null;
  version: string | null;
}

export interface McpSession {
  readonly serverInfo: McpServerInfo;
  /** Which transport the server answered on. */
  readonly transport: 'streamable_http' | 'sse';
  listTools(): Promise<McpToolList>;
  /**
   * Calls a tool: `structuredContent` when present, else the concatenated text content parsed as JSON (or the text
   * itself when it is not JSON). A result with `isError` is McpError('tool').
   */
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

export interface OpenMcpSessionOptions {
  url: string;
  /** Sent as `Authorization: Bearer …`; null for none. Never logged and never part of an error. */
  accessToken: string | null;
  allowLoopback: boolean;
  lookup?: LookupFn;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
  maxResponseBytes?: number;
  maxTools?: number;
  /**
   * The caller's deadline: when it aborts, every request of the session in flight is cut (the guard aborts the HTTP
   * request) and pending calls reject with `timeout`.
   */
  signal?: AbortSignal;
}

const CLIENT_INFO = { name: 'ai-company', version: '1.0.0' };

/** Removes NUL characters, which PostgreSQL text and jsonb refuse. */
export function stripNul(value: string): string {
  return value.includes('\u0000') ? value.replaceAll('\u0000', '') : value;
}

function optionalText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = stripNul(value);
  return text === '' ? null : text.slice(0, max);
}

/** String.prototype.toWellFormed (ES2024, Node ≥ 20): lone surrogates become U+FFFD. The TS lib here is older. */
const wellFormed = (text: string): string => (text as unknown as { toWellFormed(): string }).toWellFormed();

/** A JSON value with NUL removed from every key and string and every string well-formed (jsonb refuses both). */
function cleanJson(value: unknown, depth: number): unknown {
  if (depth > 64) throw new Error('Schema too deep');
  if (typeof value === 'string') return wellFormed(stripNul(value));
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map((entry) => cleanJson(entry, depth + 1));
  if (typeof value === 'object') {
    // Object.fromEntries defines own properties, so a `__proto__` key stays a plain key.
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .map(([key, entry]) => [wellFormed(stripNul(key)), cleanJson(entry, depth + 1)]),
    );
  }
  throw new Error('Not a JSON value');
}

/**
 * A tool's input schema as stored: cleaned value by value (never by editing serialized JSON, where removing an escape
 * can change what the rest means), at most `toolInputSchemaMaxBytes`; anything else becomes `{type:'object',
 * truncated:true}`.
 */
function boundedSchema(schema: unknown): Record<string, unknown> {
  const fallback = { type: 'object', truncated: true };
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return { type: 'object' };
  try {
    const clean = cleanJson(schema, 0) as Record<string, unknown>;
    if (Buffer.byteLength(JSON.stringify(clean), 'utf8') > MCP_LIMITS.toolInputSchemaMaxBytes) return fallback;
    return clean;
  } catch {
    return fallback;
  }
}

function hint(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/** Maps any failure of the SDK or the transport to an McpError; the original (which may quote a body) is dropped. */
export function toMcpError(error: unknown): McpError {
  if (error instanceof McpError) return error;
  if (error instanceof StreamableHTTPError || error instanceof SseError) {
    const status = error.code ?? 0;
    if (status === 401 || status === 403) return new McpError('auth', 'The server refused the credentials');
    if (status === 413) return new McpError('too_large', 'The server sent a response that is too large');
    if (status === 408 || status === 504) return new McpError('timeout', 'The server did not answer in time');
    if (status >= 500 || status === 429) return new McpError('unreachable', 'The server could not answer');
    return new McpError('protocol', 'The server did not answer as an MCP server');
  }
  if (error instanceof SdkMcpError) {
    if (error.code === ErrorCode.RequestTimeout) return new McpError('timeout', 'The server did not answer in time');
    if (error.code === ErrorCode.ConnectionClosed) return new McpError('unreachable', 'The server closed the connection');
    return new McpError('protocol', 'The server answered with an MCP error');
  }
  return new McpError('protocol', 'The server did not answer as an MCP server');
}

/** The initialize POST was refused in a way that suggests a legacy HTTP+SSE server. */
function suggestsLegacySse(error: unknown): boolean {
  return error instanceof StreamableHTTPError && (error.code === 400 || error.code === 404 || error.code === 405);
}

export async function openMcpSession(options: OpenMcpSessionOptions): Promise<McpSession> {
  const url = new URL(options.url);
  const callTimeoutMs = options.callTimeoutMs ?? MCP_LIMITS.callTimeoutMs;
  const connectTimeoutMs = options.connectTimeoutMs ?? MCP_LIMITS.connectTimeoutMs;
  const maxTools = options.maxTools ?? MCP_LIMITS.maxTools;
  const guarded = createGuardedFetch({
    allowLoopback: options.allowLoopback,
    ...(options.lookup ? { lookup: options.lookup } : {}),
    maxBodyBytes: options.maxResponseBytes ?? MCP_LIMITS.maxResponseBytes,
    timeoutMs: callTimeoutMs,
    connectTimeoutMs,
    sameOrigin: url.origin,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const signal = options.signal;
  const withSignal = <T extends { timeout: number }>(requestOptions: T): T & { signal?: AbortSignal } => (signal ? { ...requestOptions, signal } : requestOptions);
  const requestInit: RequestInit = options.accessToken === null ? {} : { headers: { Authorization: `Bearer ${options.accessToken}` } };

  const connect = async (kind: 'streamable_http' | 'sse'): Promise<Client> => {
    const client = new Client(CLIENT_INFO, { capabilities: {} });
    // Errors surface through the awaited calls; the transport's background reports are not logged (may quote bodies).
    client.onerror = () => undefined;
    const transport =
      kind === 'streamable_http'
        ? new StreamableHTTPClientTransport(url, { fetch: guarded, requestInit, reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1_000, maxReconnectionDelay: 1_000, reconnectionDelayGrowFactor: 1 } })
        : new SSEClientTransport(url, { fetch: guarded, requestInit });
    try {
      await client.connect(transport, withSignal({ timeout: connectTimeoutMs }));
      return client;
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
  };

  if (signal?.aborted) throw new McpError('timeout', 'The session was cancelled');
  let client: Client;
  let transport: McpSession['transport'] = 'streamable_http';
  try {
    client = await connect('streamable_http');
  } catch (error) {
    if (signal?.aborted) throw new McpError('timeout', 'The session was cancelled');
    if (!suggestsLegacySse(error)) throw toMcpError(error);
    transport = 'sse';
    try {
      client = await connect('sse');
    } catch (sseError) {
      if (signal?.aborted) throw new McpError('timeout', 'The session was cancelled');
      throw toMcpError(sseError);
    }
  }

  const version = client.getServerVersion();
  let closed = false;
  const request = <T>(run: () => Promise<T>): Promise<T> => {
    if (closed) return Promise.reject(new McpError('protocol', 'The session is closed'));
    if (signal?.aborted) return Promise.reject(new McpError('timeout', 'The session was cancelled'));
    return run().catch((error: unknown) => {
      if (signal?.aborted) throw new McpError('timeout', 'The session was cancelled');
      throw toMcpError(error);
    });
  };

  return {
    serverInfo: { name: optionalText(version?.name, 200), version: optionalText(version?.version, 100) },
    transport,

    async listTools() {
      const tools: McpToolInfo[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      let truncated = false;
      for (let page = 0; page < MCP_LIMITS.maxToolPages; page++) {
        const result = await request(() => client.listTools(cursor === undefined ? {} : { cursor }, withSignal({ timeout: callTimeoutMs })));
        for (const tool of result.tools) {
          const name = stripNul(tool.name);
          if (name === '' || name.length > MCP_LIMITS.toolNameMax || seen.has(name)) continue;
          if (tools.length >= maxTools) {
            truncated = true;
            break;
          }
          seen.add(name);
          tools.push({
            name,
            title: optionalText(tool.title ?? tool.annotations?.title, 200),
            description: optionalText(tool.description, MCP_LIMITS.toolDescriptionMax),
            inputSchema: boundedSchema(tool.inputSchema),
            readOnlyHint: hint(tool.annotations?.readOnlyHint),
            destructiveHint: hint(tool.annotations?.destructiveHint),
          });
        }
        if (truncated || !result.nextCursor) break;
        if (tools.length >= maxTools) {
          truncated = true;
          break;
        }
        cursor = result.nextCursor;
      }
      return { tools, truncated };
    },

    async callTool(name, args) {
      const result = await request(() => client.callTool({ name, arguments: args }, undefined, withSignal({ timeout: callTimeoutMs })));
      const content = Array.isArray(result.content) ? (result.content as { type?: unknown; text?: unknown }[]) : [];
      const text = content
        .filter((part) => part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text as string)
        .join('');
      if (Buffer.byteLength(text, 'utf8') > MCP_LIMITS.maxToolResultBytes) throw new McpError('too_large', 'The tool result is too large');
      if (result.isError === true) throw new McpError('tool', 'The tool returned an error');
      if (result.structuredContent !== undefined && result.structuredContent !== null) return result.structuredContent;
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return text;
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      await client.close().catch(() => undefined);
    },
  };
}
